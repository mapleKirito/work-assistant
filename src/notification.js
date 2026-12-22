const http = require('http');
const https = require('https');
const { URL } = require('url');

/**
 * 通过 wxmsg API 发送微信消息
 * GET /send?openid=xxx&title=xxx&msg=xxx
 *
 * @param {string} openid  用户微信 openid
 * @param {string} title   消息标题
 * @param {string} msg     消息正文
 * @param {string} baseUrl 推送服务地址
 * @returns {Promise<{success, body}>}
 */
function sendWxMessage(openid, title, msg, baseUrl) {
  return new Promise((resolve) => {
    if (!openid) {
      resolve({ success: false, body: '未配置 openid' });
      return;
    }

    let url;
    try {
      url = new URL(baseUrl);
    } catch {
      resolve({ success: false, body: '推送服务地址无效' });
      return;
    }
    url.searchParams.set('openid', openid);
    url.searchParams.set('title', title);
    url.searchParams.set('msg', msg);

    const lib = url.protocol === 'https:' ? https : http;

    const req = lib.get(url.toString(), {
      headers: {
        'User-Agent': 'WorkAssistant/1.0'
      }
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        resolve({
          success: res.statusCode >= 200 && res.statusCode < 300,
          statusCode: res.statusCode,
          body: data
        });
      });
    });

    req.on('error', (err) => {
      resolve({ success: false, body: err.message });
    });

    req.setTimeout(10000, () => {
      req.destroy();
      resolve({ success: false, body: '请求超时' });
    });
  });
}

/** 结束/开始时刻：当天只显示 HH:MM，跨天补 M/D */
function formatReminderTime(value) {
  const s = String(value || '');
  const date = s.slice(0, 10);
  const clock = s.slice(11, 16);
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (date === todayStr) return clock;
  const [, m, d] = date.split('-');
  return `${parseInt(m, 10)}/${parseInt(d, 10)} ${clock}`;
}

/** 剩余时间的人话描述，用于桌面通知正文 */
function formatRemaining(ms) {
  const totalMin = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h && m) return `${h} 小时 ${m} 分钟`;
  if (h) return `${h} 小时`;
  return `${totalMin} 分钟`;
}

/**
 * 生成计划到期提醒的标题与正文（微信与桌面通知共用，保证两个渠道口径一致）
 * @param {object} plan 计划对象 { title, start_at, end_at, description }
 */
function buildPlanReminder(plan) {
  const title = '⏰ 任务即将结束';

  let body = `「${plan.title}」`;
  if (plan.start_at) body += `\n开始: ${formatReminderTime(plan.start_at)}`;
  if (plan.end_at)   body += `\n结束: ${formatReminderTime(plan.end_at)}`;
  if (plan.description) body += `\n${plan.description}`;

  return { title, body };
}

/**
 * 桌面系统通知用的到期提醒：更紧凑，并带「还剩多久」
 * @param {object} plan
 * @param {number} diffMs 距离结束时间的毫秒数
 */
function buildSystemPlanReminder(plan, diffMs) {
  const title = '⏰ 任务即将结束';

  let body = `「${plan.title}」`;
  if (plan.end_at) {
    body += `将于 ${formatReminderTime(plan.end_at)} 结束`;
    if (Number.isFinite(diffMs) && diffMs >= 0) body += `（还剩 ${formatRemaining(diffMs)}）`;
  }
  if (plan.description) body += `\n${plan.description}`;

  return { title, body };
}

/**
 * 发送计划提醒（微信）
 * @param {object} plan  计划对象 { title, start_at, end_at, plan_date, description }
 * @param {string} openid
 * @param {string} baseUrl
 * @returns {Promise<{success, body}>}
 */
function sendPlanReminder(plan, openid, baseUrl) {
  const { title, body } = buildPlanReminder(plan);
  return sendWxMessage(openid, title, body, baseUrl);
}

module.exports = { sendWxMessage, sendPlanReminder, buildPlanReminder, buildSystemPlanReminder };
