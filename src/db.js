const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

let db = null;   // sql.js Database 实例
let SQL = null;   // sql.js 模块
let dbPath = '';
let dirty = false;
let saveTimer = null;
let lastRecovery = '';   // 非空表示本次启动是从备份恢复的（值 = 备份文件名）

function getDbPath() {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, 'assistant.db');
}

/* ================================================================
 *  落盘可靠性
 *  1. 原子写：先写 .tmp 并 fsync，再 rename 覆盖 —— rename 是原子的，
 *     断电只会留下「旧库完整」或「新库完整」，不会出现半截文件。
 *  2. 启动轮转：每次启动把当前库拷成 .bak1，旧的往后顺延，保留最近 3 份。
 *     这样任何一次异常退出，手里至少有一份「上次正常读到的库」。
 *  3. 损坏自动恢复：主库读不出来时按 .bak1 → .bak2 → .bak3 依次尝试，
 *     拿到能用的就写回主路径，并把坏文件改名留档，不静默重建空库。
 * ================================================================ */
const BACKUP_COUNT = 3;

function backupPath(index) {
  return `${dbPath}.bak${index}`;
}

/** 启动轮转：main → bak1 → bak2 → bak3（超出份数的丢弃） */
function rotateBackups() {
  if (!fs.existsSync(dbPath)) return;
  try {
    if (fs.existsSync(backupPath(BACKUP_COUNT))) fs.unlinkSync(backupPath(BACKUP_COUNT));
    for (let i = BACKUP_COUNT - 1; i >= 1; i--) {
      if (fs.existsSync(backupPath(i))) fs.renameSync(backupPath(i), backupPath(i + 1));
    }
    fs.copyFileSync(dbPath, backupPath(1));
  } catch (e) {
    // 备份失败不能挡住启动，但要留下痕迹
    console.warn('[db] 备份轮转失败（不影响启动）:', e.message);
  }
}

/** 原子写入：写临时文件 + fsync + rename */
function writeAtomic(targetPath, buffer) {
  const tmpPath = `${targetPath}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, buffer, 0, buffer.length, 0);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

/** 打开一个候选文件；能读到 plans 表才算有效，否则视为损坏 */
function openCandidate(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (!buffer.length) throw new Error('文件为空');

  const candidate = new SQL.Database(buffer);
  try {
    const stmt = candidate.prepare(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'plans'"
    );
    stmt.step();
    const hasPlans = Number(stmt.getAsObject().c) > 0;
    stmt.free();
    if (!hasPlans) throw new Error('缺少 plans 表');
  } catch (e) {
    candidate.close();
    throw e;
  }
  return candidate;
}

/** 依次尝试主库与备份，返回被采用的文件名（主库正常时返回空串） */
function openWithFallback() {
  const candidates = [dbPath];
  for (let i = 1; i <= BACKUP_COUNT; i++) candidates.push(backupPath(i));

  let sawAnyFile = false;
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    sawAnyFile = true;
    try {
      db = openCandidate(candidate);
      if (candidate === dbPath) return '';
      const used = path.basename(candidate);
      // 把坏掉的主库改名留档，方便事后人工比对；同一位置只留最新一份
      try {
        const corruptPath = `${dbPath}.corrupt`;
        if (fs.existsSync(corruptPath)) fs.unlinkSync(corruptPath);
        fs.renameSync(dbPath, corruptPath);
      } catch (e) {
        console.warn('[db] 损坏文件改名失败:', e.message);
      }
      console.warn(`[db] 主库不可用，已从 ${used} 恢复`);
      return used;
    } catch (e) {
      console.error(`[db] ${path.basename(candidate)} 读取失败: ${e.message}`);
    }
  }

  // 一个都读不出来：全新库，或所有文件都崩了（此时 .corrupt 里仍留着原件）
  if (sawAnyFile) console.error('[db] 所有数据库文件均不可用，已新建空库');
  db = new SQL.Database();
  return '';
}

async function initDB() {
  SQL = await initSqlJs();
  dbPath = getDbPath();

  rotateBackups();
  const recoveredFrom = openWithFallback();
  if (recoveredFrom) lastRecovery = recoveredFrom;

  db.run(`
    CREATE TABLE IF NOT EXISTS plans (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      title         TEXT    NOT NULL,
      description   TEXT    DEFAULT '',
      plan_date     TEXT    NOT NULL,
      start_at      TEXT    DEFAULT '',
      end_at        TEXT    DEFAULT '',
      completed_at  TEXT    DEFAULT '',
      is_completed  INTEGER DEFAULT 0,
      notified      INTEGER DEFAULT 0,
      script_path   TEXT    DEFAULT '',
      script_args   TEXT    DEFAULT '',
      task_type           TEXT    DEFAULT 'normal',
      monitor_script      TEXT    DEFAULT '',
      monitor_args        TEXT    DEFAULT '[]',
      monitor_interval    INTEGER DEFAULT 30,
      monitor_timeout     INTEGER DEFAULT 60,
      monitor_paused      INTEGER DEFAULT 0,
      monitor_status      TEXT    DEFAULT '',
      monitor_last_check_at TEXT  DEFAULT '',
      monitor_last_message  TEXT  DEFAULT '',
      monitor_triggered_at  TEXT  DEFAULT '',
      created_at    TEXT    DEFAULT (datetime('now','localtime')),
      updated_at    TEXT    DEFAULT (datetime('now','localtime'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT DEFAULT ''
    )
  `);

  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('wx_openid',     '')");
  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('wx_notify_url', 'http://wxmsg.dev.10.133.0.141.nip.io/send')");
  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('notify_before', '120')");
  // 到期提醒同步弹桌面系统通知（默认开，未配置微信时也能单独提醒）
  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('sys_notify_enabled', '1')");
  // 常驻与启动：关窗默认驻留托盘（提醒才靠得住），开机自启默认关，启动默认静默
  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('close_to_tray',     '1')");
  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('auto_launch',       '0')");
  db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('auto_launch_hidden','1')");

  migrateSchema();

  saveDB();

  // 每 30 秒自动持久化
  saveTimer = setInterval(() => {
    if (dirty) saveDB();
  }, 30000);

  return db;
}

/* ================================================================
 *  旧库结构迁移（幂等，每次启动执行）
 *  - 新增 start_at / end_at 两个完整日期时间字段
 *  - 新增 completed_at：实际完成时刻，与 end_at（计划结束时间）彻底拆开
 *  - 旧版把「勾完成的时刻」写进 end_at 并打 end_at_auto = 1，
 *    迁移时还原为 completed_at = end_at、end_at = ''，然后丢掉该列
 *  - 旧 deadline_time（只有 HH:MM）合并进 end_at
 *  - 提醒提前量旧默认 15 分钟升级为 120 分钟
 * ================================================================ */
function migrateSchema() {
  const cols = queryAll('PRAGMA table_info(plans)').map((c) => c.name);

  if (!cols.includes('start_at')) {
    db.run("ALTER TABLE plans ADD COLUMN start_at TEXT DEFAULT ''");
  }
  if (!cols.includes('end_at')) {
    db.run("ALTER TABLE plans ADD COLUMN end_at TEXT DEFAULT ''");
  }
  if (!cols.includes('completed_at')) {
    db.run("ALTER TABLE plans ADD COLUMN completed_at TEXT DEFAULT ''");
  }

  const monitorColumns = [
    ['task_type', "TEXT DEFAULT 'normal'"],
    ['monitor_script', "TEXT DEFAULT ''"],
    ['monitor_args', "TEXT DEFAULT '[]'"],
    ['monitor_interval', 'INTEGER DEFAULT 30'],
    ['monitor_timeout', 'INTEGER DEFAULT 60'],
    ['monitor_paused', 'INTEGER DEFAULT 0'],
    ['monitor_status', "TEXT DEFAULT ''"],
    ['monitor_last_check_at', "TEXT DEFAULT ''"],
    ['monitor_last_message', "TEXT DEFAULT ''"],
    ['monitor_triggered_at', "TEXT DEFAULT ''"]
  ];
  for (const [name, definition] of monitorColumns) {
    if (!cols.includes(name)) {
      db.run(`ALTER TABLE plans ADD COLUMN ${name} ${definition}`);
    }
  }

  /*
   * end_at_auto = 1 的语义是「end_at 这个值其实是勾选完成的时刻」。
   * 新模型把两者拆成独立列，所以把它搬回 completed_at，并清空 end_at
   * —— 完成后的可见区间仍由「结束时间与完成时间取较晚者」兜住，表现不变。
   */
  if (cols.includes('end_at_auto')) {
    db.run(
      `UPDATE plans
          SET completed_at = end_at, end_at = ''
        WHERE end_at_auto = 1
          AND COALESCE(end_at, '') != ''
          AND COALESCE(completed_at, '') = ''`
    );
    try {
      db.run('ALTER TABLE plans DROP COLUMN end_at_auto');
    } catch (e) {
      console.warn('[db] 旧列 end_at_auto 未能删除（不影响使用）:', e.message);
    }
  }

  if (cols.includes('deadline_time')) {
    db.run(
      `UPDATE plans SET end_at = plan_date || ' ' || deadline_time
        WHERE (end_at IS NULL OR end_at = '')
          AND deadline_time IS NOT NULL AND deadline_time != ''`
    );
    try {
      db.run('ALTER TABLE plans DROP COLUMN deadline_time');
    } catch (e) {
      console.warn('[db] 旧列 deadline_time 未能删除（不影响使用）:', e.message);
    }
  }

  db.run("UPDATE plans SET start_at = plan_date || ' 00:00' WHERE start_at IS NULL OR start_at = ''");
  db.run("UPDATE settings SET value = '120' WHERE key = 'notify_before' AND value = '15'");
}

/**
 * 写入磁盘（原子写，失败不清 dirty，下个周期会重试）
 *
 * 注意：sql.js 的 db.export() 内部会 close + reopen 数据库连接，
 * 所以保存之后 last_insert_rowid()、临时表等连接级状态都会重置。
 * 需要在插入后拿 rowid 的调用方，必须先取值再 saveDB()。
 */
function saveDB() {
  if (!db || !dbPath) return false;
  try {
    writeAtomic(dbPath, Buffer.from(db.export()));
    dirty = false;
    return true;
  } catch (e) {
    console.error('[db] 保存失败:', e.message);
    return false;
  }
}

function markDirty() { dirty = true; }

function getDB() { return db; }

function closeDB() {
  if (saveTimer) { clearInterval(saveTimer); saveTimer = null; }
  if (db) { saveDB(); db.close(); db = null; }
}

/* ---- 工具函数 ---- */

/** 查询多行，返回对象数组 */
function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

/** 查询单行 */
function queryOne(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  let row;
  if (stmt.step()) row = stmt.getAsObject();
  stmt.free();
  return row;
}

/** 执行写操作，自动标记 dirty */
function runSql(sql, params = []) {
  db.run(sql, params);
  markDirty();
}

/** 获取最后插入的 rowid */
function lastInsertRowId() {
  const row = queryOne("SELECT last_insert_rowid() as id");
  return row ? Number(row.id) : 0;
}

/* ---- 设置快捷读写 ---- */
function getSetting(key) {
  const row = queryOne('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : '';
}

function setSetting(key, value) {
  runSql(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?',
    [key, value, value]
  );
}

module.exports = {
  initDB, getDB, closeDB, saveDB,
  queryAll, queryOne, runSql, lastInsertRowId,
  getSetting, setSetting,
  getLastRecovery: () => lastRecovery
};
