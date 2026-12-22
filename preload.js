const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // ---- 计划 CRUD ----
  getPlans:       (date)           => ipcRenderer.invoke('get-plans', date),
  getPlansByDate: (startDate, endDate) => ipcRenderer.invoke('get-plans-by-date', startDate, endDate),
  getDonePlans:   (date)           => ipcRenderer.invoke('get-done-plans', date),
  addPlan:        (plan)           => ipcRenderer.invoke('add-plan', plan),
  updatePlan:     (id, data)       => ipcRenderer.invoke('update-plan', id, data),
  deletePlan:     (id)             => ipcRenderer.invoke('delete-plan', id),
  toggleComplete: (id, completed)  => ipcRenderer.invoke('toggle-complete', id, completed),

  // ---- Python 脚本 ----
  runScript:   (scriptPath, args)  => ipcRenderer.invoke('run-script', scriptPath, args),
  browseScript: ()                 => ipcRenderer.invoke('browse-script'),

  // ---- 后台监控 ----
  browseMonitorScript: ()          => ipcRenderer.invoke('browse-monitor-script'),
  checkMonitorNow: (id)            => ipcRenderer.invoke('check-monitor-now', id),
  setMonitorPaused: (id, paused)   => ipcRenderer.invoke('set-monitor-paused', id, paused),
  getMonitorStatus: (id)           => ipcRenderer.invoke('get-monitor-status', id),
  onMonitorEvent: (callback)       => {
    ipcRenderer.on('monitor-event', (_, data) => callback(data));
  },
  onScriptOutput: (callback)       => {
    ipcRenderer.on('script-output', (_, data) => callback(data));
  },

  // ---- 设置 ----
  getSettings:  ()            => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings)    => ipcRenderer.invoke('save-settings', settings),
  // 开机自启要写系统注册表，可能失败，单独一个通道好把失败原因带回界面
  setAutoLaunch: (enabled, hidden) => ipcRenderer.invoke('set-auto-launch', enabled, hidden),

  // ---- 通知 ----
  testSystemNotify: ()        => ipcRenderer.invoke('test-system-notify'),
  testNotify:   ()            => ipcRenderer.invoke('test-notify'),
  onNotify:     (callback)    => {
    ipcRenderer.on('notify-event', (_, data) => callback(data));
  },

  // ---- 统计 ----
  getStats: (date) => ipcRenderer.invoke('get-stats', date),

  // ---- 版本信息 ----
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),

  // ---- 版本更新 ----
  getUpdateInfo: ()          => ipcRenderer.invoke('update-info'),
  checkUpdate: ()            => ipcRenderer.invoke('update-check'),
  getUpdateChannel: ()       => ipcRenderer.invoke('update-channel'),
  setUpdateChannel: (ch)     => ipcRenderer.invoke('update-set-channel', ch),
  getMutedVersion: ()        => ipcRenderer.invoke('update-muted'),
  muteVersion: (version)     => ipcRenderer.invoke('update-mute', version),
  unmuteVersion: ()          => ipcRenderer.invoke('update-unmute'),
  downloadUpdate: (latest)   => ipcRenderer.invoke('update-download', latest),
  cancelUpdateDownload: ()   => ipcRenderer.invoke('update-cancel'),
  installUpdate: (filePath)  => ipcRenderer.invoke('update-install', filePath),
  revealUpdate: (filePath)   => ipcRenderer.invoke('update-reveal', filePath),
  onUpdateProgress: (callback) => {
    ipcRenderer.on('update-progress', (_, data) => callback(data));
  },
  onUpdateAvailable: (callback) => {
    ipcRenderer.on('update-available', (_, data) => callback(data));
  },
  onUpdateChannel: (callback) => {
    ipcRenderer.on('update-channel', (_, channel) => callback(channel));
  },
  onUpdateCheckRequest: (callback) => {
    ipcRenderer.on('update-check-request', () => callback());
  },

  // ---- 系统 ----
  // 托盘右键「新建计划」→ 主进程把窗口唤起来再通知渲染层打开弹窗
  onOpenAddPlan: (callback) => {
    ipcRenderer.on('open-add-plan', () => callback());
  },
  platform: process.platform
});
