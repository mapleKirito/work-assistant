const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { queryAll, queryOne, runSql, saveDB } = require('./db');

const PROTOCOL_PREFIX = 'WA_MONITOR ';
const MAX_CONCURRENT = 2;
const MAX_STDOUT = 64 * 1024;
const MAX_STDERR = 16 * 1024;

function fmtDateTime(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function monitorSignature(plan) {
  return JSON.stringify([
    plan.monitor_script || '',
    plan.monitor_args || '[]',
    Number(plan.monitor_interval) || 30,
    Number(plan.monitor_timeout) || 60
  ]);
}

function parseMonitorArgs(value) {
  const args = JSON.parse(value || '[]');
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    throw new Error('监控参数必须是 JSON 字符串数组');
  }
  return args;
}

function parseMonitorOutput(stdout) {
  const lines = stdout.split(/\r?\n/).filter((line) => line.startsWith(PROTOCOL_PREFIX));
  if (lines.length !== 1) {
    throw new Error(lines.length ? '监控脚本输出了多条协议结果' : '监控脚本未输出 WA_MONITOR 协议结果');
  }

  const result = JSON.parse(lines[0].slice(PROTOCOL_PREFIX.length));
  if (!result || typeof result.matched !== 'boolean') {
    throw new Error('监控协议的 matched 必须是布尔值');
  }

  return {
    matched: result.matched,
    title: String(result.title || '').slice(0, 100),
    message: String(result.message || '').slice(0, 2000)
  };
}

function runPowerShell(plan) {
  let proc;
  let cancel = () => {};
  const timeoutSec = Math.min(300, Math.max(5, Number(plan.monitor_timeout) || 60));
  const promise = new Promise((resolve) => {
    try {
      if (!plan.monitor_script || !fs.existsSync(plan.monitor_script)) {
        resolve({ success: false, error: `监控脚本不存在: ${plan.monitor_script || '未配置'}` });
        return;
      }
      if (path.extname(plan.monitor_script).toLowerCase() !== '.ps1') {
        resolve({ success: false, error: '后台监控目前仅支持 PowerShell .ps1 脚本' });
        return;
      }

      const args = parseMonitorArgs(plan.monitor_args);
      proc = spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-File', plan.monitor_script,
        ...args
      ], {
        cwd: path.dirname(plan.monitor_script),
        shell: false,
        windowsHide: true,
        env: { ...process.env }
      });
    } catch (error) {
      resolve({ success: false, error: error.message });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let cancelled = false;
    let timedOut = false;
    let closed = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const killTree = () => {
      if (closed || !proc.pid) return;
      if (process.platform === 'win32') {
        const killer = spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], {
          shell: false,
          windowsHide: true
        });
        killer.once('error', () => proc.kill());
        killer.once('close', () => {
          if (!closed) proc.kill();
        });
      } else {
        proc.kill();
      }
    };

    cancel = () => {
      cancelled = true;
      killTree();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutSec * 1000);

    proc.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-MAX_STDOUT);
    });
    proc.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-MAX_STDERR);
    });

    proc.once('error', (error) => {
      finish({ success: false, error: `PowerShell 启动失败: ${error.message}` });
    });

    proc.once('close', (code) => {
      closed = true;
      if (cancelled) {
        finish({ success: false, cancelled: true });
        return;
      }
      if (timedOut) {
        finish({ success: false, error: `监控脚本执行超时（${timeoutSec} 秒）` });
        return;
      }
      if (code !== 0) {
        finish({ success: false, error: (stderr || stdout || `退出码 ${code}`).trim() });
        return;
      }

      try {
        const result = parseMonitorOutput(stdout);
        finish({ success: true, ...result });
      } catch (error) {
        finish({ success: false, error: `监控协议错误: ${error.message}` });
      }
    });
  });

  return { promise, cancel: () => cancel() };
}

class MonitorManager {
  constructor({ onTriggered, onEvent }) {
    this.onTriggered = onTriggered;
    this.onEvent = onEvent || (() => {});
    this.plans = new Map();
    this.running = new Map();
    this.nextAt = new Map();
    this.timer = null;
    this.started = false;
    this.stopping = false;
    this.runSequence = 0;
  }

  isActive(plan) {
    const now = fmtDateTime();
    return plan.task_type === 'monitor'
      && !plan.is_completed
      && !plan.monitor_paused
      && String(plan.monitor_script || '').trim() !== ''
      && (!plan.start_at || String(plan.start_at).slice(0, 16) <= now)
      && (!plan.end_at || String(plan.end_at).slice(0, 16) >= now);
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.stopping = false;
    this.sync();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  sync() {
    if (!this.started || this.stopping) return;
    const rows = queryAll("SELECT * FROM plans WHERE task_type = 'monitor'");
    const seen = new Set();

    for (const plan of rows) {
      const id = Number(plan.id);
      seen.add(id);
      const previous = this.plans.get(id);
      const signature = monitorSignature(plan);
      const active = this.isActive(plan);
      const running = this.running.get(id);

      if (running && (!active || running.signature !== signature)) running.cancel();
      this.plans.set(id, plan);

      if (!active) {
        this.nextAt.delete(id);
      } else if (!previous || monitorSignature(previous) !== signature || !this.isActive(previous)) {
        this.nextAt.set(id, Date.now());
      } else if (!this.nextAt.has(id) && !running) {
        this.nextAt.set(id, Date.now());
      }
    }

    for (const id of this.plans.keys()) {
      if (seen.has(id)) continue;
      const running = this.running.get(id);
      if (running) running.cancel();
      this.plans.delete(id);
      this.nextAt.delete(id);
    }

    this.tick();
  }

  tick() {
    if (!this.started || this.stopping) return;
    const now = Date.now();

    for (const [id, plan] of this.plans) {
      if (this.running.size >= MAX_CONCURRENT) break;
      if (!this.isActive(plan) || this.running.has(id)) continue;
      if ((this.nextAt.get(id) || 0) > now) continue;
      this.execute(plan).catch((error) => {
        console.error(`[monitor] 检测异常 plan=${id}:`, error);
      });
    }
  }

  async runNow(id) {
    if (this.stopping) return { success: false, reason: 'stopping', msg: '应用正在退出' };
    const plan = queryOne("SELECT * FROM plans WHERE id = ? AND task_type = 'monitor'", [id]);
    if (!plan) return { success: false, reason: 'not-found', msg: '监控任务不存在' };
    if (plan.is_completed) return { success: false, reason: 'completed', msg: '任务已完成，如需检测请先恢复监控' };
    if (plan.monitor_paused) return { success: false, reason: 'paused', msg: '监控已暂停，请先恢复监控' };
    if (this.running.has(Number(id))) return { success: false, reason: 'running', msg: '该监控正在检测中' };
    if (this.running.size >= MAX_CONCURRENT) return { success: false, reason: 'busy', msg: '当前检测任务较多，请稍后重试' };

    const now = fmtDateTime();
    if (plan.start_at && String(plan.start_at).slice(0, 16) > now) {
      return { success: false, reason: 'not-started', msg: '还未到监控开始时间' };
    }
    if (plan.end_at && String(plan.end_at).slice(0, 16) < now) {
      return { success: false, reason: 'ended', msg: '已超过监控截止时间' };
    }

    this.plans.set(Number(id), plan);
    return await this.execute(plan);
  }

  getStatus(id) {
    const running = this.running.has(Number(id));
    const plan = queryOne('SELECT monitor_status, monitor_last_check_at, monitor_last_message, monitor_triggered_at FROM plans WHERE id = ?', [id]);
    return plan ? { ...plan, running } : null;
  }

  async execute(plan) {
    const id = Number(plan.id);
    if (this.running.has(id)) return { success: false, reason: 'running', msg: '该监控正在检测中' };

    const signature = monitorSignature(plan);
    const runId = ++this.runSequence;
    const runner = runPowerShell(plan);
    this.running.set(id, { ...runner, signature, runId });
    this.nextAt.delete(id);

    runSql("UPDATE plans SET monitor_status = 'running', monitor_last_message = '' WHERE id = ?", [id]);
    saveDB();
    this.onEvent({ type: 'status', planId: id, status: 'running' });

    const result = await runner.promise;
    const entry = this.running.get(id);
    if (!entry || entry.runId !== runId) return { success: false, reason: 'stale' };
    this.running.delete(id);

    if (result.cancelled || this.stopping) return { success: false, reason: 'cancelled' };

    const latest = queryOne('SELECT * FROM plans WHERE id = ?', [id]);
    if (!latest || monitorSignature(latest) !== signature) return { success: false, reason: 'stale' };

    if (result.success && result.matched) {
      const handled = await this.onTriggered(latest, result);
      if (handled) {
        this.nextAt.delete(id);
        this.sync();
        return { success: true, matched: true, message: result.message };
      }
    }

    const message = result.success
      ? (result.message || '条件尚未满足')
      : (result.error || '监控脚本执行失败');
    const status = result.success ? 'waiting' : 'error';
    const checkedAt = fmtDateTime();

    runSql(
      `UPDATE plans SET monitor_status = ?, monitor_last_check_at = ?, monitor_last_message = ?
       WHERE id = ?`,
      [status, checkedAt, message, id]
    );
    saveDB();

    const updated = { ...latest, monitor_status: status, monitor_last_check_at: checkedAt, monitor_last_message: message };
    this.plans.set(id, updated);
    if (this.isActive(updated)) {
      const interval = Math.min(3600, Math.max(5, Number(updated.monitor_interval) || 30));
      this.nextAt.set(id, Date.now() + interval * 1000);
    } else {
      this.nextAt.delete(id);
    }

    this.onEvent({ type: 'status', planId: id, status, message });
    return { success: result.success, matched: false, message };
  }

  async stopPlan(id) {
    const numericId = Number(id);
    this.nextAt.delete(numericId);
    this.plans.delete(numericId);
    const running = this.running.get(numericId);
    if (running) {
      running.cancel();
      await running.promise;
    }
  }

  async stopAll() {
    if (this.stopping) return;
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    const runners = [...this.running.values()];
    for (const runner of runners) runner.cancel();
    await Promise.allSettled(runners.map((runner) => runner.promise));
    this.plans.clear();
    this.nextAt.clear();
    this.running.clear();
  }
}

module.exports = { MonitorManager, parseMonitorOutput, parseMonitorArgs };
