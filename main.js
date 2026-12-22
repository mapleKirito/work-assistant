const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, Notification, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { initDB, closeDB, saveDB, queryAll, queryOne, runSql, lastInsertRowId, getSetting, setSetting, getLastRecovery } = require('./src/db');
const { runPythonScript } = require('./src/python-runner');
const { sendWxMessage, sendPlanReminder, buildSystemPlanReminder } = require('./src/notification');
const { MonitorManager, parseMonitorArgs } = require('./src/monitor');
const update = require('./src/update');

let mainWindow;
let tray = null;
let notifyTimer = null;
let trayTipShown = false;   // 「已最小化到托盘」只提示一次，避免每次关窗都弹
let isQuitting = false;     // 托盘菜单「退出」置 true，用来区分「关窗隐藏」与「真正退出」
let monitorManager = null;
let monitorCleanup = null;
let sysNotifyUnsupportedLogged = false;   // 系统不支持桌面通知时只记一次日志
let updateChannelStore = null;
let updateMuteStore = null;
let updateBootTimer = null;
const updateState = { checking: false, downloading: false, abort: null };

/**
 * 开机自启的静默启动参数。
 * Electron 的 openAsHidden 只在 macOS 生效，Windows 上只能自己往注册表里塞参数，
 * 启动时再自己判断。
 */
const HIDDEN_FLAG = '--hidden';
const wantsHiddenStart = process.argv.includes(HIDDEN_FLAG);

/* ================================================================
 *  单实例锁
 *  数据库是「整库内存 + 每次覆盖写回文件」，两个实例同时运行会互相覆盖，
 *  后写的那个实例会把另一个实例里新建的任务整段抹掉；定时提醒也会双发。
 *  所以第二个实例只做一件事：把已有窗口唤到前台，然后退出。
 *
 *  这里用模块顶层 return 直接掐掉后续所有 IPC 注册与生命周期，
 *  避免第二个实例在退出前还往 ipcMain 上挂 handler。
 * ================================================================ */
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
  return;
}

app.on('second-instance', () => {
  // 已有实例可能在托盘里藏着，这里直接走「恢复窗口」的统一入口
  showMainWindow();
});

/*
 * Windows 上桌面 toast 依赖 AppUserModelId，未设置时打包后的应用可能弹不出来
 * 或显示成 electron；与 package.json 的 build.appId 保持一致。
 */
if (process.platform === 'win32') {
  app.setAppUserModelId('com.assistant.work');
}

/* ================================================================
 *  版本信息
 *  - 版本号唯一来源：package.json 的 version（由 electron-builder 注入）
 *  - 构建时间 / git 提交：打包前由 scripts/version.js stamp 写入 build-info.json
 * ================================================================ */
let buildInfoCache;   // undefined = 未读取；null = 无可用构建信息

function readBuildInfo() {
  if (buildInfoCache !== undefined) return buildInfoCache;

  try {
    const info = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8'));
    if (info.version !== app.getVersion()) {
      // 构建信息与当前代码不同步，丢弃时间/提交信息以免误导
      console.warn(`[version] build-info(${info.version}) 与 package.json(${app.getVersion()}) 不一致，已忽略`);
      buildInfoCache = null;
    } else {
      buildInfoCache = info;
    }
  } catch {
    buildInfoCache = null;
  }

  return buildInfoCache;
}

function getAppInfo() {
  const build = readBuildInfo();
  const packaged = app.isPackaged;

  return {
    version: app.getVersion(),
    buildTime: packaged && build ? build.buildTime : '',
    gitCommit: packaged && build ? build.gitCommit : null,
    gitBranch: packaged && build ? build.gitBranch : null,
    gitDirty: packaged && build ? build.gitDirty : null,
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    packaged
  };
}

/* ================================================================
 *  版本更新
 *  更新渠道（stable / dev）与忽略版本记录落在 userData 的独立 JSON 文件，
 *  不混进业务数据库；安装包按渠道分目录，两个渠道的同号包互不覆盖。
 * ================================================================ */
function getUpdateChannelStore() {
  if (!updateChannelStore) {
    updateChannelStore = new update.ChannelStore(app.getPath('userData'));
    updateChannelStore.load();
  }
  return updateChannelStore;
}

function getUpdateMuteStore() {
  if (!updateMuteStore) {
    updateMuteStore = new update.MuteStore(app.getPath('userData'));
    updateMuteStore.load();
  }
  return updateMuteStore;
}

function updateRoot() {
  return update.defaultInstallDir(app.getPath('userData'));
}

function updateDir(channel) {
  const c = update.resolveChannel(channel || getUpdateChannelStore().get());
  return path.join(updateRoot(), c);
}

async function checkUpdate() {
  if (updateState.checking) return { ok: false, error: '正在检查更新，请稍候' };
  updateState.checking = true;
  try {
    return await update.checkForUpdates({
      current: app.getVersion(),
      channel: getUpdateChannelStore().get()
    });
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    updateState.checking = false;
  }
}

/** 切换渠道：落盘 → 重建托盘菜单（radio 勾选跟着变）→ 广播给界面重新检查 */
function setUpdateChannel(channel) {
  const c = getUpdateChannelStore().set(channel);
  setImmediate(() => refreshTray());
  sendToRenderer('update-channel', c);
  return c;
}

async function downloadUpdate(latest) {
  if (updateState.downloading) return { ok: false, error: '已有安装包正在下载' };
  updateState.downloading = true;
  updateState.abort = new AbortController();
  const notify = (p) => sendToRenderer('update-progress', p);
  try {
    return await update.downloadInstaller({
      latest,
      dir: updateDir(latest.channel),
      signal: updateState.abort.signal,
      onProgress: notify
    });
  } finally {
    updateState.downloading = false;
    updateState.abort = null;
  }
}

/** 启动后静默探一次：有新版才通知界面，网络不通就一声不响 */
async function silentCheckUpdate() {
  const r = await checkUpdate().catch(() => null);
  if (r && r.ok && r.updateAvailable && r.latest) {
    sendToRenderer('update-available', r);
  }
}

/** 安装包路径属于不可信输入：只允许操作更新目录内的文件 */
function isWithinUpdateRoot(filePath) {
  const root = path.resolve(updateRoot());
  const target = path.resolve(String(filePath || ''));
  const rel = path.relative(root, target);
  return !!filePath && !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/* ================================================================
 *  Window
 *  关窗默认不退出：拦下 close 改成 hide()，窗口实例留着（渲染层状态、
 *  脚本输出监听都还在），下次从托盘恢复是秒开的。
 *  真正退出只有一条路：托盘菜单「退出」→ isQuitting = true。
 * ================================================================ */
function createWindow({ hidden = false } = {}) {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: '工作助手',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    backgroundColor: '#15171c',
    show: false
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    // 开机静默启动时不弹窗口，只挂托盘等着
    if (!hidden) mainWindow.show();
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    // 关窗驻留托盘是默认行为，用户可在设置/托盘菜单里关掉
    if (!isCloseToTray() || !tray || tray.isDestroyed()) return;
    event.preventDefault();
    hideToTray();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/* ================================================================
 *  托盘常驻
 *  「关窗就退出」的旧模型下，提醒只在窗口开着时有效，关掉就静默——
 *  这是「结束前 2 小时提醒」最大的漏洞。托盘把进程留住，调度器才能一直跑。
 * ================================================================ */

/** 关窗是否驻留托盘（默认开；老库升级后设置项缺省也按开处理） */
function isCloseToTray() {
  return getSetting('close_to_tray') !== '0';
}

/** 到期提醒是否同步弹桌面系统通知（默认开；老库缺省也按开处理） */
function isSystemNotifyEnabled() {
  return getSetting('sys_notify_enabled') !== '0';
}

function loadTrayIcon() {
  const iconPath = path.join(__dirname, 'assets', 'tray.png');
  try {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
    console.warn('[tray] 图标为空:', iconPath);
  } catch (e) {
    console.warn('[tray] 图标加载失败:', e.message);
  }
  return null;
}

/** 托盘要显示的两个数：待办（含逾期）与已逾期，口径与侧栏统计一致 */
function trayCounts() {
  const nowStr = fmtDateTime(new Date());
  const today = nowStr.slice(0, 10);
  const pending = Number(queryOne(
    `SELECT COUNT(*) AS c FROM plans WHERE is_completed = 0 AND ${PENDING_ON_DATE}`,
    [today]
  ).c) || 0;
  const overdue = Number(queryOne(
    `SELECT COUNT(*) AS c FROM plans
      WHERE is_completed = 0 AND COALESCE(end_at, '') != '' AND ${END_AT} < ?`,
    [nowStr]
  ).c) || 0;
  return { pending, overdue };
}

function trayTooltip() {
  const { pending, overdue } = trayCounts();
  if (!pending) return '工作助手 · 没有待办';
  return `工作助手 · 待办 ${pending} 项${overdue > 0 ? `（逾期 ${overdue}）` : ''}`;
}

function buildTrayMenu() {
  const { pending, overdue } = trayCounts();
  return Menu.buildFromTemplate([
    {
      label: pending
        ? `待办 ${pending} 项${overdue > 0 ? ` · 逾期 ${overdue}` : ''}`
        : '没有待办',
      enabled: false
    },
    { type: 'separator' },
    { label: '显示主窗口', click: () => showMainWindow() },
    {
      label: '新建计划',
      click: () => {
        showMainWindow();
        sendToRenderer('open-add-plan');
      }
    },
    {
      label: '检查更新…',
      click: () => {
        showMainWindow();
        sendToRenderer('update-check-request');
      }
    },
    {
      label: '更新渠道',
      submenu: [
        {
          label: '正式版（stable）',
          type: 'radio',
          checked: getUpdateChannelStore().get() === 'stable',
          click: () => setUpdateChannel('stable')
        },
        {
          label: '开发版（dev）',
          type: 'radio',
          checked: getUpdateChannelStore().get() === 'dev',
          click: () => setUpdateChannel('dev')
        }
      ]
    },
    { type: 'separator' },
    {
      label: '关闭窗口时驻留托盘',
      type: 'checkbox',
      checked: isCloseToTray(),
      click: (item) => {
        setSetting('close_to_tray', item.checked ? '1' : '0');
        saveDB();
        refreshTray();
      }
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: getSetting('auto_launch') === '1',
      click: (item) => {
        applyAutoLaunch(item.checked, getSetting('auto_launch_hidden') !== '0');
      }
    },
    { type: 'separator' },
    { label: '退出工作助手', click: () => quitApp() }
  ]);
}

/** 刷新 tooltip 与菜单（菜单里的待办数是动态的，所以整块重建） */
function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  try {
    tray.setToolTip(trayTooltip());
    tray.setContextMenu(buildTrayMenu());
  } catch (e) {
    console.warn('[tray] 刷新失败:', e.message);
  }
}

function createTray() {
  const icon = loadTrayIcon();
  if (!icon) {
    console.warn('[tray] 没有可用图标，放弃托盘常驻');
    return false;
  }

  tray = new Tray(icon);
  tray.setToolTip('工作助手');
  // Windows 上单击/双击都恢复窗口；右键由 setContextMenu 接管
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  refreshTray();
  return true;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function hideToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();

  if (!trayTipShown && tray && !tray.isDestroyed()) {
    trayTipShown = true;
    try {
      tray.displayBalloon({
        title: '工作助手仍在后台运行',
        content: '提醒服务没有停止。双击托盘图标回到窗口，右键可退出。'
      });
    } catch (e) {
      console.warn('[tray] 气泡提示失败:', e.message);
    }
  }
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

/** 往渲染层发事件；页面还在加载时等加载完再发，避免启动瞬间的指令丢失 */
function sendToRenderer(channel, payload) {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    });
    return;
  }
  win.webContents.send(channel, payload);
}

/* ================================================================
 *  后台监控与系统通知
 * ================================================================ */
function getMonitorManager() {
  if (!monitorManager) {
    monitorManager = new MonitorManager({
      onTriggered: handleMonitorTriggered,
      onEvent: (event) => sendToRenderer('monitor-event', event)
    });
  }
  return monitorManager;
}

const activeNotifications = new Set();

/**
 * 弹出系统桌面通知（Windows 11 走原生 toast）。
 * @param {string} title
 * @param {string} body
 * @param {object} [options]
 * @param {number|null} [options.planId]      点击通知后回传给渲染层的计划 id
 * @param {string} [options.eventChannel]     点击后发往渲染层的通道（monitor-event / notify-event）
 */
function showSystemNotification(title, body, options = {}) {
  const { planId = null, eventChannel = 'monitor-event' } = options;

  if (!Notification.isSupported()) {
    return { success: false, msg: '当前系统不支持桌面通知' };
  }

  try {
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    const notificationOptions = { title, body };
    if (fs.existsSync(iconPath)) notificationOptions.icon = iconPath;

    const notification = new Notification(notificationOptions);
    // 保持引用：通知对象在展示期间被 GC 回收会丢失 click 事件
    activeNotifications.add(notification);
    const release = () => activeNotifications.delete(notification);

    notification.on('click', () => {
      release();
      showMainWindow();
      if (planId) sendToRenderer(eventChannel, { type: 'focused', planId });
    });
    notification.on('close', release);
    notification.on('failed', release);

    notification.show();
    return { success: true };
  } catch (error) {
    console.error('[system-notify] 提交失败:', error);
    return { success: false, msg: error.message || '系统通知提交失败' };
  }
}

function handleMonitorTriggered(plan, result) {
  const current = queryOne(
    "SELECT * FROM plans WHERE id = ? AND task_type = 'monitor' AND is_completed = 0 AND monitor_paused = 0",
    [plan.id]
  );
  if (!current || current.monitor_script !== plan.monitor_script || current.monitor_args !== plan.monitor_args) {
    return false;
  }

  const nowStr = fmtDateTime(new Date());
  const message = result.message || `「${current.title}」监控条件已满足`;
  runSql(
    `UPDATE plans SET is_completed = 1, completed_at = ?, monitor_paused = 1,
                      monitor_status = 'success', monitor_triggered_at = ?,
                      monitor_last_check_at = ?, monitor_last_message = ?,
                      updated_at = datetime('now','localtime')
     WHERE id = ? AND is_completed = 0 AND task_type = 'monitor' AND monitor_paused = 0`,
    [nowStr, nowStr, nowStr, message, current.id]
  );
  // 先落库再通知：即使通知被系统拦截，重启后也不会重复执行和重复完成
  saveDB();

  const notifyResult = showSystemNotification(
    result.title || '后台任务完成',
    message,
    { planId: current.id, eventChannel: 'monitor-event' }
  );
  if (!notifyResult.success) {
    const errorMessage = `${message}\n系统通知提交失败：${notifyResult.msg}`;
    runSql('UPDATE plans SET monitor_last_message = ? WHERE id = ?', [errorMessage, current.id]);
    saveDB();
  }

  sendToRenderer('monitor-event', {
    type: 'triggered',
    planId: current.id,
    title: current.title,
    notified: notifyResult.success
  });
  return true;
}

/* ================================================================
 *  开机自启
 *  Windows 写在 HKCU\...\CurrentVersion\Run，值是「"<exe 路径>" 参数...」。
 *  - 打包后 execPath 就是「工作助手.exe」，不需要参数
 *  - 开发模式 execPath 是 electron.exe，必须把项目目录当参数传进去，
 *    否则开机起来的是一个没有入口的空 Electron 壳
 * ================================================================ */
function loginItemArgs(hidden) {
  const args = app.isPackaged ? [] : [path.resolve(__dirname)];
  if (hidden) args.push(HIDDEN_FLAG);
  return args;
}

function applyAutoLaunch(enabled, hidden) {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: loginItemArgs(hidden)
    });

    /*
     * 关闭时按「带/不带 --hidden」各写一次 false：
     * 用户先在静默模式开着、再关掉静默、再取消自启，注册表里可能残留一条
     * 参数不同的旧项。Windows 上删的是同名键，两次调用是幂等的。
     */
    if (!enabled) {
      app.setLoginItemSettings({
        openAtLogin: false,
        path: process.execPath,
        args: loginItemArgs(!hidden)
      });
    }

    setSetting('auto_launch', enabled ? '1' : '0');
    setSetting('auto_launch_hidden', hidden ? '1' : '0');
    saveDB();
    refreshTray();

    return { success: true, enabled, hidden };
  } catch (e) {
    console.error('[autolaunch] 设置失败:', e);
    return { success: false, msg: e.message || '写入开机启动项失败' };
  }
}

/**
 * 启动时对齐一次注册表。
 * 重装、换安装目录、换 exe 名之后，Run 项还指着旧路径 —— 系统不会报错，
 * 只是开机再也不启动。这里以数据库里的用户意图为准，发现对不上就重写。
 */
function reconcileAutoLaunch() {
  if (getSetting('auto_launch') !== '1') return;

  const hidden = getSetting('auto_launch_hidden') !== '0';
  try {
    const probe = app.getLoginItemSettings({
      path: process.execPath,
      args: loginItemArgs(hidden)
    });
    if (!probe.openAtLogin) {
      console.log('[autolaunch] 注册表项缺失或路径已失效，重新写入');
      applyAutoLaunch(true, hidden);
    }
  } catch (e) {
    console.warn('[autolaunch] 校准失败:', e.message);
  }
}

/* ================================================================
 *  IPC — 计划管理
 * ================================================================ */
const START_DATE = `COALESCE(NULLIF(substr(start_at, 1, 10), ''), plan_date)`;
const END_DATE   = `COALESCE(substr(end_at, 1, 10), '')`;
const DONE_DATE  = `COALESCE(substr(completed_at, 1, 10), '')`;
/** 结束时刻截到分钟：老数据可能带秒，直接比字符串会把同一分钟判错 */
const END_AT     = `substr(end_at, 1, 16)`;

/*
 * 可见区间的上界：计划结束日与完成日取较晚者（区间取最大）。
 *   - 两者都有 → 取更晚的那个：逾期补完成时，完成日把区间往后撑开
 *   - 只有结束时间 → 用结束日
 *   - 只有完成时间（未设结束时间的任务）→ 用完成日
 *   - 都没有 → 空串，交给调用方兜底
 * 空串必须显式排除，否则 '' 会按字典序排在所有日期之前。
 */
const VISIBLE_UNTIL = `CASE
    WHEN ${END_DATE} = ''  THEN ${DONE_DATE}
    WHEN ${DONE_DATE} = '' THEN ${END_DATE}
    WHEN ${DONE_DATE} > ${END_DATE} THEN ${DONE_DATE}
    ELSE ${END_DATE}
  END`;

/*
 * 未完成的任务在某天是否可见：
 *   只要能开始，就一直可见——从开始那天起，每天都能看到，直到被标记完成或删除。
 *   - 有结束时间：没到结束日算「进行中 / 未开始」，过了结束日算「逾期」
 *   - 无结束时间：一直算「进行中」（长期任务），不会因为过了当天而消失
 */
const PENDING_ON_DATE = `${START_DATE} <= ?`;

/*
 * 已完成的任务在某天是否可见：
 *   开始日 <= 该天 <= 可见上界（结束日与完成日的较晚者）
 *   逾期补完成的任务，上界变成完成日，所以完成当天及之前仍可见、可取消完成。
 *   上界为空（既没结束时间、也没完成时间的老数据）→ 退回「只在开始当天可见」。
 */
const DONE_ON_DATE = `
  ${START_DATE} <= ?
  AND CASE WHEN (${VISIBLE_UNTIL}) = '' THEN ${START_DATE} ELSE (${VISIBLE_UNTIL}) END >= ?
`;

/*
 * 计划区间的上界：有结束时间就用结束日；没有结束时间（长期任务）就用完成日。
 * 两者都没有 → 空串，表示「没有期限」。
 *
 * 注意它和 VISIBLE_UNTIL 的区别：VISIBLE_UNTIL 取两者的较晚者，是为「今天视图」
 * 服务——逾期后补完成的任务，完成日会把可见区间往后撑开，好让完成当天还能看见它。
 * 而这里要回答的是「那时的计划范围」，所以结束日优先，只有没设结束时间才用完成日。
 */
const PLANNED_UNTIL = `CASE
    WHEN ${END_DATE} != '' THEN ${END_DATE}
    ELSE ${DONE_DATE}
  END`;

/*
 * 计划区间：那一天是否落在这项任务的计划范围里。
 *   开始日 <= 查看日 <= 计划上界；上界为空（无结束时间也未完成的长期任务）→ 无期限，一直算在区间内。
 *
 * 只用于**未来日期**的查阅——那天还没到，能依据的只有计划本身。
 * 过去的日期不能用它：逾期未完成的任务虽然早过了计划结束日，但它一直欠着到今天，
 * 那天它在列表里（挂着逾期标记），不该因为「区间已过」就当作不存在。
 */
const PLANNED_ON_DATE = `
  ${START_DATE} <= ?
  AND CASE WHEN (${PLANNED_UNTIL}) = '' THEN 1 ELSE (${PLANNED_UNTIL}) >= ? END
`;

/*
 * 已完成任务的存在终点：实际完成日。
 * 任务做完了就不会再出现在之后的日期里，所以历史/未来查阅都用它当右端点。
 * 没有完成时间的老数据退回计划结束日；两者都没有就退回开始日（只在开始当天可见）。
 */
const DONE_LIFE_END = `CASE
    WHEN ${DONE_DATE} != '' THEN ${DONE_DATE}
    WHEN ${END_DATE} != '' THEN ${END_DATE}
    ELSE ${START_DATE}
  END`;

/*
 * 完成统计的日期口径：按「实际完成日」算，不是按可见区间算。
 *
 * 可见性回答的是「这一天该不该显示它」，完成度回答的是「哪天真正做完的」，
 * 两件事混用会让数字漂移：
 *   - 长任务昨天完成、今天还在可见区间里  → 不该算进「今天完成」
 *   - 逾期任务今天才补完成                → 明天不该从统计里掉下去
 *   - 翻回历史日期                        → 不该看到那天"完成"了今天才做完的任务
 * 所以统计只认 completed_at 的日期。老数据没有完成时间（旧版勾完成不留时刻），
 * 退回用计划结束日近似，避免升级后数字突然归零。
 */
const DONE_AT_DATE = `is_completed = 1
  AND COALESCE(NULLIF(substr(completed_at, 1, 10), ''), substr(end_at, 1, 10), '') = ?`;

/**
 * 待办列表。
 *
 * 三种情形，可见性口径必须分开：
 *   今天（实时清单）—— 未完成任务从开始日起每天都可见，逾期的一直留在列表里当欠账，
 *                    直到标记完成或删除。这是日常使用时「还剩什么没做完」的清单。
 *   过去的日期 —— 只要任务在那天已经开始了，它那天就在列表里：未完成的任务不会自己消失，
 *                10/02 就该做完却一直没做的，10/07 查过去它仍然挂着「逾期」欠在那儿。
 *                所以这里**不设右端点**，只看开始日。
 *   未来的日期 —— 那天还没到，能依据的只有计划本身，所以按计划区间筛：那天有安排才列出。
 *                否则历史欠账会把未来每天塞满。
 * 三种情形都不看完成时间决定状态：状态由渲染层按真实时刻算，与查看哪个日期无关。
 */
ipcMain.handle('get-plans', (_, date) => {
  const nowStr = fmtDateTime(new Date());
  const today = nowStr.slice(0, 10);

  if (date !== today) {
    // 查阅视图：按当天的日程顺序排（开始时刻升序），不把逾期项顶到最前
    const sql = `SELECT * FROM plans
       WHERE is_completed = 0 AND ${date < today ? START_DATE + ' <= ?' : PLANNED_ON_DATE}
       ORDER BY ${START_DATE} ASC,
                COALESCE(NULLIF(end_at, ''), '') ASC,
                id ASC`;
    return queryAll(sql, date < today ? [date] : [date, date]);
  }

  return queryAll(
    `SELECT * FROM plans
     WHERE is_completed = 0 AND ${PENDING_ON_DATE}
     ORDER BY
       CASE WHEN COALESCE(end_at, '') != '' AND ${END_AT} < ? THEN 0 ELSE 1 END ASC,
       CASE WHEN COALESCE(end_at, '') = '' THEN 1 ELSE 0 END ASC,
       COALESCE(NULLIF(end_at, ''), start_at) ASC,
       id ASC`,
    [date, nowStr]
  );
});

/**
 * 已完成、且该日期仍属有效的计划：列表里划横线展示。
 *   今天 —— 用可见区间（含完成日），保证完成后当天还能看到并取消完成
 *   其它日期 —— 区间右端点是**实际完成日**：做完之后就不会再出现在更晚的日期里，
 *              而完成日之前（含完成日）都算它当时还在，查那段历史能看到它。
 */
ipcMain.handle('get-done-plans', (_, date) => {
  const nowStr = fmtDateTime(new Date());
  const isToday = date === nowStr.slice(0, 10);

  if (!isToday) {
    return queryAll(
      `SELECT * FROM plans
       WHERE is_completed = 1 AND ${START_DATE} <= ? AND (${DONE_LIFE_END}) >= ?
       ORDER BY ${START_DATE} ASC,
                COALESCE(NULLIF(end_at, ''), NULLIF(substr(completed_at, 1, 16), ''), '') ASC,
                id ASC`,
      [date, date]
    );
  }

  return queryAll(
    `SELECT * FROM plans
     WHERE is_completed = 1 AND ${DONE_ON_DATE}
     ORDER BY
       COALESCE(NULLIF(${END_AT}, ''), NULLIF(substr(completed_at, 1, 16), ''), start_at) ASC,
       id ASC`,
    [date, date]
  );
});

/** 区间查询：返回与 [startDate, endDate] 有交集的所有计划 */
ipcMain.handle('get-plans-by-date', (_, startDate, endDate) => {
  return queryAll(
    `SELECT * FROM plans
     WHERE ${START_DATE} <= ?
       AND (
         -- 未完成且没设结束时间：右端无限延伸，任何后续区间都包含它
         (is_completed = 0 AND ${END_DATE} = '')
         OR (${VISIBLE_UNTIL}) >= ?
       )
     ORDER BY ${START_DATE} ASC,
       COALESCE(NULLIF(${END_AT}, ''), start_at) ASC`,
    [endDate, startDate]
  );
});

ipcMain.handle('add-plan', (_, plan) => {
  const startAt = normDateTime(plan.start_at);
  const endAt   = normDateTime(plan.end_at);

  // 前端 savePlan 已经拦过一次，这里兜底：任何入口都不许写进空区间
  const rangeError = validateRange(startAt, endAt);
  if (rangeError) return { success: false, reason: 'bad-range', msg: rangeError };
  const monitorError = validateMonitorConfig(plan);
  if (monitorError) return { success: false, reason: 'bad-monitor', msg: monitorError };

  const taskType = plan.task_type === 'monitor' ? 'monitor' : 'normal';
  runSql(
    `INSERT INTO plans (
       title, description, plan_date, start_at, end_at, script_path, script_args,
       task_type, monitor_script, monitor_args, monitor_interval, monitor_timeout,
       monitor_paused, monitor_status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      plan.title,
      plan.description || '',
      planDateOf(startAt) || plan.plan_date,
      startAt,
      endAt,
      plan.script_path || '',
      plan.script_args || '',
      taskType,
      taskType === 'monitor' ? String(plan.monitor_script || '').trim() : '',
      taskType === 'monitor' ? String(plan.monitor_args || '[]').trim() : '[]',
      taskType === 'monitor' ? Number(plan.monitor_interval) || 30 : 30,
      taskType === 'monitor' ? Number(plan.monitor_timeout) || 60 : 60,
      0,
      taskType === 'monitor' ? 'waiting' : ''
    ]
  );
  // 必须先把 rowid 取出来再落盘：saveDB() 内部的 db.export() 会关闭并重开连接，
  // 之后 last_insert_rowid() 会归零
  const newId = lastInsertRowId();
  saveDB();
  getMonitorManager().sync();
  return { success: true, id: newId };
});

/** 只允许这些列被更新，避免前端传入的 key 直接拼进 SQL */
const UPDATABLE_FIELDS = [
  'title', 'description', 'plan_date', 'start_at', 'end_at',
  'script_path', 'script_args', 'task_type', 'monitor_script',
  'monitor_args', 'monitor_interval', 'monitor_timeout'
];

/** 区间合法性：结束时间必须晚于开始时间（不设结束时间永远合法） */
function validateRange(startAt, endAt) {
  if (!endAt) return '';
  if (!startAt) return '缺少开始时间';
  if (endAt <= startAt) return '结束时间需要晚于开始时间';
  return '';
}

function validateMonitorConfig(plan) {
  if (plan.task_type !== 'monitor') return '';
  if (!String(plan.monitor_script || '').trim()) return '后台监控需要选择判断脚本';
  if (!/\.ps1$/i.test(String(plan.monitor_script).trim())) return '监控判断脚本目前仅支持 .ps1';
  try {
    parseMonitorArgs(plan.monitor_args || '[]');
  } catch (error) {
    return error.message;
  }
  const interval = Number(plan.monitor_interval) || 30;
  const timeout = Number(plan.monitor_timeout) || 60;
  if (!Number.isInteger(interval) || interval < 5 || interval > 3600) return '检测间隔需要是 5～3600 秒的整数';
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 300) return '单次超时需要是 5～300 秒的整数';
  return '';
}

ipcMain.handle('update-plan', (_, id, data) => {
  const current = queryOne('SELECT * FROM plans WHERE id = ?', [id]);
  if (!current) return { success: false, reason: 'not-found', msg: '计划不存在' };

  /*
   * 时间字段统一归一化成 'YYYY-MM-DD HH:MM'。
   * add-plan 一直走 normDateTime，这里原先只 trim，两条写入路径口径不一：
   * 一旦收到纯日期或 ISO 的 'T' 分隔格式，字符串比较就会错（'T'=0x54 > 空格=0x20），
   * 任务会当场被判成逾期或直接不可见。这里对齐。
   */
  const payload = { ...data };
  if ('start_at' in payload) payload.start_at = normDateTime(payload.start_at);
  if ('end_at' in payload) payload.end_at = normDateTime(payload.end_at);

  // 只改一侧时，用库里的现值补另一侧再校验
  const nextStart = 'start_at' in payload ? payload.start_at : normDateTime(current.start_at);
  const nextEnd = 'end_at' in payload ? payload.end_at : normDateTime(current.end_at);

  const rangeError = validateRange(nextStart, nextEnd);
  if (rangeError) return { success: false, reason: 'bad-range', msg: rangeError };
  const monitorError = validateMonitorConfig({ ...current, ...payload });
  if (monitorError) return { success: false, reason: 'bad-monitor', msg: monitorError };

  const sets = [];
  const vals = [];

  // 没有任何可更新字段时直接返回，别为了重算 plan_date 白写一次库
  if (!Object.keys(payload).some((k) => UPDATABLE_FIELDS.includes(k))) {
    return { success: true };
  }

  // plan_date 是 start_at 的派生值，始终跟着开始时间走
  if (nextStart) payload.plan_date = planDateOf(nextStart);

  for (const [k, v] of Object.entries(payload)) {
    if (!UPDATABLE_FIELDS.includes(k)) continue;
    sets.push(`${k} = ?`);
    vals.push(typeof v === 'string' ? v.trim() : v);
  }

  // 结束时间被手工改过 → 重置提醒标记，让它按新的结束时间重新提醒
  if ('end_at' in payload && normDateTime(current.end_at) !== payload.end_at) {
    sets.push('notified = 0');
  }

  if (!sets.length) return { success: true };

  /*
   * 不变式：完成时间不早于开始时间。
   * 已完成的计划也可以编辑（改期 / 改内容），若把开始时间挪到完成时间之后，
   * 「开始日 <= D <= max(结束日, 完成日)」就会无解，任务当场从所有日期消失。
   * 这里把完成时间抬到新的开始时间，保住区间。
   */
  if ('start_at' in payload) {
    const completedAt = String(current.completed_at || '').slice(0, 16);
    if (completedAt && nextStart && completedAt < nextStart) {
      sets.push('completed_at = ?');
      vals.push(nextStart);
    }
  }

  sets.push("updated_at = datetime('now','localtime')");
  vals.push(id);
  runSql(`UPDATE plans SET ${sets.join(', ')} WHERE id = ?`, vals);
  saveDB();
  getMonitorManager().sync();
  return { success: true };
});

ipcMain.handle('delete-plan', async (_, id) => {
  await getMonitorManager().stopPlan(id);
  runSql('DELETE FROM plans WHERE id = ?', [id]);
  saveDB();
  return { success: true };
});

/*
 * 勾选完成 / 取消完成
 *
 * 完成时只写 completed_at，绝不改 end_at —— 计划结束时间是「原本打算什么时候做完」，
 * 完成时间是「实际什么时候做完」，两者是独立属性。逾期后补完成的任务，
 * 原计划结束时间会保留下来用于复盘（渲染层据此显示「迟 N 天完成」）。
 * 可见区间上界取 end_at 与 completed_at 的较晚者，所以补完成后不会当场消失。
 *
 * 未开始的计划（现在 < start_at）不允许勾完成，只能先编辑调整时间；
 * 这个判断放在主进程，前端绕过去也拦得住。
 */
ipcMain.handle('toggle-complete', async (_, id, completed) => {
  const plan = queryOne(
    'SELECT start_at, end_at, completed_at, is_completed FROM plans WHERE id = ?',
    [id]
  );
  if (!plan) return { success: false, reason: 'not-found', msg: '计划不存在' };

  const nowStr = fmtDateTime(new Date());
  const startAt = String(plan.start_at || '').slice(0, 16);

  if (completed) {
    if (startAt && nowStr < startAt) {
      return {
        success: false,
        reason: 'not-started',
        msg: `计划 ${startAt} 才开始，还不能标记完成（可先编辑调整时间）`
      };
    }
    runSql(
      `UPDATE plans SET is_completed = 1, completed_at = ?,
                        monitor_paused = CASE WHEN task_type = 'monitor' THEN 1 ELSE monitor_paused END,
                        monitor_status = CASE WHEN task_type = 'monitor' THEN 'paused' ELSE monitor_status END,
                        updated_at = datetime('now','localtime')
        WHERE id = ?`,
      [nowStr, id]
    );
    saveDB();
    getMonitorManager().sync();
    return {
      success: true,
      completedAt: nowStr,
      // 比计划结束时间晚了几天（0 = 按时完成）
      lateDays: lateDaysOf(plan.end_at, nowStr),
      hasEnd: String(plan.end_at || '').trim() !== ''
    };
  }

  /*
   * 取消完成 = 任务重新变活，提醒资格一起恢复。
   * 已完成的任务不进调度队列，notified 会冻在 1；
   * 不重置的话，取消完成后它就永远收不到提醒了。
   */
  runSql(
    `UPDATE plans SET is_completed = 0, completed_at = '', notified = 0,
                      monitor_paused = CASE WHEN task_type = 'monitor' THEN 1 ELSE monitor_paused END,
                      monitor_status = CASE WHEN task_type = 'monitor' THEN 'paused' ELSE monitor_status END,
                      updated_at = datetime('now','localtime')
      WHERE id = ?`,
    [id]
  );
  saveDB();
  getMonitorManager().sync();
  return { success: true, completedAt: '' };
});

/** 完成日期比计划结束日期晚了几天（按自然日算；未逾期或没有计划结束时间返回 0） */
function lateDaysOf(endAt, completedAt) {
  const e = String(endAt || '').slice(0, 10);
  const c = String(completedAt || '').slice(0, 10);
  if (!e || !c || c <= e) return 0;
  const d1 = new Date(`${e}T00:00:00`);
  const d2 = new Date(`${c}T00:00:00`);
  const diff = Math.round((d2 - d1) / 86400000);
  return diff > 0 ? diff : 0;
}

/* ================================================================
 *  IPC — Python 脚本
 * ================================================================ */
ipcMain.handle('run-script', async (event, scriptPath, args) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const onOutput = (data, type) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('script-output', { data, type });
    }
  };
  return await runPythonScript(scriptPath, args || '', onOutput);
});

ipcMain.handle('browse-script', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 Python 脚本',
    filters: [
      { name: 'Python 脚本', extensions: ['py', 'pyw'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('browse-monitor-script', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 PowerShell 监控脚本',
    filters: [{ name: 'PowerShell 脚本', extensions: ['ps1'] }],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('check-monitor-now', async (_, id) => {
  return await getMonitorManager().runNow(id);
});

ipcMain.handle('set-monitor-paused', (_, id, paused) => {
  const plan = queryOne("SELECT * FROM plans WHERE id = ? AND task_type = 'monitor'", [id]);
  if (!plan) return { success: false, msg: '监控任务不存在' };
  if (plan.is_completed) return { success: false, msg: '已完成任务不能恢复监控，请先取消完成' };

  const value = paused ? 1 : 0;
  runSql(
    'UPDATE plans SET monitor_paused = ?, monitor_status = ? WHERE id = ?',
    [value, paused ? 'paused' : 'waiting', id]
  );
  saveDB();
  getMonitorManager().sync();
  sendToRenderer('monitor-event', { type: 'status', planId: Number(id), status: paused ? 'paused' : 'waiting' });
  return { success: true, paused: !!paused };
});

ipcMain.handle('get-monitor-status', (_, id) => {
  return getMonitorManager().getStatus(id);
});

/* ================================================================
 *  IPC — 设置
 * ================================================================ */
ipcMain.handle('get-settings', () => {
  return {
    wx_openid:     getSetting('wx_openid'),
    wx_notify_url: getSetting('wx_notify_url'),
    notify_before: parseInt(getSetting('notify_before'), 10) || 120,
    // 到期提醒的桌面系统通知
    sys_notify_enabled:   isSystemNotifyEnabled(),
    sys_notify_available: Notification.isSupported(),
    // 常驻与启动
    close_to_tray:     isCloseToTray(),
    auto_launch:       getSetting('auto_launch') === '1',
    auto_launch_hidden: getSetting('auto_launch_hidden') !== '0',
    // 托盘建不起来（图标缺失等）时前端要把这几个开关置灰，否则是空开关
    tray_available:    !!tray && !tray.isDestroyed()
  };
});

ipcMain.handle('save-settings', (_, settings) => {
  if (settings.wx_openid !== undefined)     setSetting('wx_openid', settings.wx_openid);
  if (settings.wx_notify_url !== undefined)  setSetting('wx_notify_url', settings.wx_notify_url);
  if (settings.notify_before !== undefined)  setSetting('notify_before', String(settings.notify_before));
  if (settings.sys_notify_enabled !== undefined) {
    setSetting('sys_notify_enabled', settings.sys_notify_enabled ? '1' : '0');
  }
  // 关窗行为改完立即生效，不需要重启
  if (settings.close_to_tray !== undefined)  setSetting('close_to_tray', settings.close_to_tray ? '1' : '0');
  saveDB();
  refreshTray();
  return { success: true };
});

/**
 * 开机自启单独一个通道：它要写系统注册表，会失败（权限、策略限制），
 * 混在 save-settings 里就没法告诉用户「哪一项没成」。
 */
ipcMain.handle('set-auto-launch', (_, enabled, hidden) => {
  return applyAutoLaunch(!!enabled, hidden !== false);
});

/* ================================================================
 *  IPC — 微信通知
 * ================================================================ */
ipcMain.handle('test-system-notify', () => {
  return showSystemNotification('工作助手系统通知', '系统通知连接正常，任务到期提醒与后台监控结果都会通过这里弹出。');
});

ipcMain.handle('test-notify', async () => {
  const openid    = getSetting('wx_openid');
  const notifyUrl = getSetting('wx_notify_url');

  if (!openid) {
    return { success: false, msg: '请先配置微信 OpenID' };
  }

  const result = await sendWxMessage(
    openid,
    '🔔 测试消息',
    `工作助手通知已连通！\n当前时间: ${new Date().toLocaleString('zh-CN')}`,
    notifyUrl
  );

  return {
    success: result.success,
    msg: result.success ? '测试消息已发送，请查看微信' : `发送失败: ${result.body}`
  };
});

/* ================================================================
 *  IPC — 统计
 * ================================================================ */
ipcMain.handle('get-stats', (_, date) => {
  const nowStr = fmtDateTime(new Date());
  const total      = Number(queryOne('SELECT COUNT(*) as c FROM plans').c);
  const todayTotal = Number(queryOne(
    `SELECT COUNT(*) as c FROM plans WHERE is_completed = 0 AND ${PENDING_ON_DATE}`,
    [date]
  ).c);
  // 「今天完成了多少」按完成时间统计，与列表里能看到几条划线无关
  const todayDone  = Number(queryOne(
    `SELECT COUNT(*) as c FROM plans WHERE ${DONE_AT_DATE}`,
    [date]
  ).c);
  // 逾期是「欠着的任务」，会跨天累积，所以按全部未完成的过期任务统计，不随查看日期变化
  const overdue    = Number(queryOne(
    `SELECT COUNT(*) as c FROM plans
     WHERE is_completed = 0 AND COALESCE(end_at, '') != '' AND ${END_AT} < ?`,
    [nowStr]
  ).c);
  return { total, todayTotal, todayDone, overdue };
});

/* ================================================================
 *  IPC — 版本信息与版本更新
 * ================================================================ */
ipcMain.handle('get-app-info', () => getAppInfo());

ipcMain.handle('update-info', () => {
  const channel = getUpdateChannelStore().get();
  return {
    base: update.resolveBase(),
    appId: update.APP_ID,
    channel,
    channelLabel: update.CHANNEL_LABELS[channel] || channel,
    channels: [...update.CHANNELS],
    platform: update.platformTag(),
    arch: update.archTag(),
    current: app.getVersion(),
    dir: updateDir()
  };
});

ipcMain.handle('update-check', () => checkUpdate());
ipcMain.handle('update-channel', () => ({ channel: getUpdateChannelStore().get() }));

// 「不再提醒此版本」：只记版本号，换版本自动重新提醒
ipcMain.handle('update-muted', () => getUpdateMuteStore().get());
ipcMain.handle('update-mute', (_, version) => getUpdateMuteStore().set(version));
ipcMain.handle('update-unmute', () => getUpdateMuteStore().clear());

ipcMain.handle('update-set-channel', (_, channel) => {
  try {
    return { ok: true, channel: setUpdateChannel(channel) };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('update-download', (_, latest) => {
  if (!latest || !latest.downloadUrl) return { ok: false, error: '缺少安装包信息' };
  return downloadUpdate(latest);
});

ipcMain.handle('update-cancel', () => {
  if (updateState.abort) updateState.abort.abort();
  return { ok: true };
});

ipcMain.handle('update-install', async (_, filePath) => {
  if (!isWithinUpdateRoot(filePath)) return { ok: false, error: '安装包路径非法' };
  const target = path.resolve(String(filePath));
  if (!fs.existsSync(target)) return { ok: false, error: '安装包不存在，请重新下载' };
  const err = await shell.openPath(target);
  return err ? { ok: false, error: err } : { ok: true };
});

ipcMain.handle('update-reveal', (_, filePath) => {
  if (!isWithinUpdateRoot(filePath)) return { ok: false, error: '路径非法' };
  const target = path.resolve(String(filePath));
  if (fs.existsSync(target)) shell.showItemInFolder(target);
  else shell.openPath(updateRoot());
  return { ok: true };
});

/* ================================================================
 *  定时提醒调度器
 *  每 60 秒检查一次：只有设置了「结束时间」的任务才提醒，
 *  且在结束前 notify_before 分钟（默认 120 分钟）内触发。
 * ================================================================ */
function startNotifyScheduler() {
  checkAndNotify();
  // 托盘上的待办数也要跟着走：跨天、增删改都在这个节奏里刷新
  refreshTray();
  notifyTimer = setInterval(() => {
    checkAndNotify();
    refreshTray();
  }, 60 * 1000);
}

async function checkAndNotify() {
  try {
    const openid    = getSetting('wx_openid');
    const notifyUrl = getSetting('wx_notify_url');
    // 两个渠道互相独立：微信没配 OpenID 时，桌面通知照样要能单独工作
    const wxReady  = !!(openid && notifyUrl);
    const sysReady = isSystemNotifyEnabled() && Notification.isSupported();
    if (isSystemNotifyEnabled() && !Notification.isSupported() && !sysNotifyUnsupportedLogged) {
      sysNotifyUnsupportedLogged = true;
      console.warn('[notify] 当前系统不支持桌面通知，仅保留微信提醒');
    }
    if (!wxReady && !sysReady) return;

    const notifyBeforeMs = (parseInt(getSetting('notify_before'), 10) || 120) * 60 * 1000;
    const now = Date.now();

    const plans = queryAll(
      `SELECT * FROM plans
        WHERE is_completed = 0 AND notified = 0
          AND end_at IS NOT NULL AND end_at != ''`
    );

    for (const plan of plans) {
      const endTime = parseDateTime(plan.end_at);
      if (!endTime) continue;

      const diff = endTime.getTime() - now;
      // 已过期的不补推；距离结束还很久的等下一轮
      if (diff < 0 || diff > notifyBeforeMs) continue;

      let wxOk = false;
      let wxError = '';
      if (wxReady) {
        const result = await sendPlanReminder(plan, openid, notifyUrl);
        wxOk = !!result.success;
        if (!wxOk) wxError = result.body || '未知错误';
      }

      let sysOk = false;
      let sysError = '';
      if (sysReady) {
        const reminder = buildSystemPlanReminder(plan, diff);
        const result = showSystemNotification(reminder.title, reminder.body, {
          planId: plan.id,
          eventChannel: 'notify-event'
        });
        sysOk = !!result.success;
        if (!sysOk) sysError = result.msg || '提交失败';
      }

      /*
       * 任一渠道送达即视为已提醒。
       * 若只按微信结果记 notified，微信失败而桌面成功时，桌面通知会每分钟重复弹一次。
       */
      if (wxOk || sysOk) {
        runSql('UPDATE plans SET notified = 1 WHERE id = ?', [plan.id]);
        saveDB();
        sendToRenderer('notify-event', {
          type: 'sent',
          planId: plan.id,
          title: plan.title,
          channels: { wx: wxOk, system: sysOk }
        });
      } else {
        console.error(`[notify] 发送失败 plan=${plan.id}: 微信=${wxError || '未启用'}；系统=${sysError || '未启用'}`);
      }
    }
  } catch (err) {
    console.error('[notify] 调度器异常:', err);
  }
}

function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

/* ================================================================
 *  日期时间工具
 *  统一存储格式：'YYYY-MM-DD HH:MM'（字典序即时间序，可直接比较）
 * ================================================================ */
function fmtDateTime(d) {
  const h = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${fmtDate(d)} ${h}:${mi}`;
}

/** 归一化任意输入为 'YYYY-MM-DD HH:MM'；空值返回 '' */
function normDateTime(value) {
  if (!value) return '';
  const s = String(value).trim().replace('T', ' ');
  const full = s.match(/^(\d{4}-\d{2}-\d{2})[ ](\d{2}:\d{2})/);
  if (full) return `${full[1]} ${full[2]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 00:00`;
  return s;
}

function planDateOf(value) {
  return String(value || '').slice(0, 10);
}

function parseDateTime(value) {
  if (!value) return null;
  const d = new Date(String(value).replace(' ', 'T') + ':00');
  return Number.isNaN(d.getTime()) ? null : d;
}

/* ================================================================
 *  App lifecycle
 * ================================================================ */
app.whenReady().then(async () => {
  await initDB();

  /*
   * 顺序有讲究：
   *   1. 先建托盘 —— 静默启动时它就是唯一的入口，建不起来就不能静默
   *   2. 再校准开机自启 —— 依赖托盘刷新菜单勾选状态
   *   3. 最后建窗口 —— 决定这一次要不要显示
   */
  const trayReady = createTray();
  reconcileAutoLaunch();

  const startHidden = wantsHiddenStart && trayReady && isCloseToTray();
  if (wantsHiddenStart && !startHidden) {
    console.log('[lifecycle] 请求了静默启动，但托盘不可用或用户关闭了驻留，改为正常显示窗口');
  }

  createWindow({ hidden: startHidden });
  startNotifyScheduler();
  getMonitorManager().start();

  // 启动后静默探一次更新：只有发现新版才提示，网络不通不打扰
  updateBootTimer = setTimeout(() => {
    updateBootTimer = null;
    silentCheckUpdate();
  }, 6000);

  // 主库损坏、已从备份恢复时告警一次：用户需要知道「最近一次改动可能没保存」
  const recoveredFrom = getLastRecovery();
  if (recoveredFrom) {
    // 静默启动时窗口是藏着的，弹框会挂在看不见的窗口上，先显示出来
    if (mainWindow && !mainWindow.isVisible()) mainWindow.show();
    dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '数据库已从备份恢复',
      message: `主数据库文件无法读取，已自动从 ${recoveredFrom} 恢复。`,
      detail:
        '最近一次改动可能没有保存进来。原文件已改名保留为 assistant.db.corrupt，' +
        '需要时可在应用数据目录中取回。',
      buttons: ['知道了']
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// 托盘菜单「退出」以及系统关机/注销都会走这里：先放行 close，再清理监控子进程
app.on('before-quit', (event) => {
  isQuitting = true;
  if (!monitorCleanup) {
    event.preventDefault();
    monitorCleanup = getMonitorManager().stopAll()
      .catch((error) => console.error('[monitor] 退出清理失败:', error))
      .finally(() => app.quit());
  }
});

app.on('will-quit', () => {
  if (notifyTimer) {
    clearInterval(notifyTimer);
    notifyTimer = null;
  }
  if (updateBootTimer) {
    clearTimeout(updateBootTimer);
    updateBootTimer = null;
  }
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  // 落盘放在退出阶段：以前挂在 window-all-closed 上，
  // 托盘常驻后那个事件不再代表「要退出」，库会一直不落盘
  closeDB();
});

app.on('window-all-closed', () => {
  /*
   * 托盘常驻时关窗走的是 hide()，根本不会走到这里。
   * 走到这里只有两种情况：用户关掉了「关闭窗口时驻留托盘」，或托盘没建起来。
   * 两种都该真的退出，否则进程会变成看不见的幽灵。
   */
  if (process.platform !== 'darwin') app.quit();
});
