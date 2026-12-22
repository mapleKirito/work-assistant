# 工作助手 · 项目速览

> 最后更新：2026-12-22 · 最新正式版 1.2.2（`ver/1.2` 保留用于后续补丁）
> 面向「新开的会话 / 刚接手的人」：读完这一份就能知道项目现状、规则边界、哪些地方不能乱动。
> 与代码不一致时，**以 `main.js` / `src/db.js` / `renderer/renderer.js` 为准**，并顺手回来修正本文档。

## 1. 这是什么

Windows 桌面端的个人工作计划管理工具（Electron 单窗口应用）：

- 计划带**开始时间**和**可选的结束时间**；结束前 2 小时通过微信和/或桌面系统通知提醒（两个渠道独立开关）
- 列表除了「今天待办」，还能翻到任意日期查阅那天的任务
- 计划可以绑定一个 Python 脚本，一键执行并实时看输出
- **后台监控任务**周期执行 PowerShell 判断脚本，条件满足后自动完成并弹 Windows 原生系统通知
- **关窗不退出**：默认收进托盘，提醒与监控继续跑；托盘图标上能看到待办数
- **开机自启可选**：开启后随系统登录静默启动，只在托盘待命
- **版本更新检查**：接入通用发布中心 `https://releases.myzhouye.com`（appId `work-assistant`），stable / dev 渠道隔离，可手动切换、检查更新、下载并经 sha256 校验后唤起安装包
- 数据全部存在本地 SQLite（sql.js + WASM），不上传

## 2. 技术栈与运行

| 项 | 说明 |
|---|---|
| 主进程 | `main.js`（Electron 33，CommonJS） |
| 渲染层 | Vue 3 **全局构建**（`renderer/vue.global.dev.js`），无打包工具、无 SFC |
| 数据库 | sql.js 1.12 —— 整库常驻内存，写操作后 `export()` 覆盖落盘 |
| 安全 | `contextIsolation: true`、`nodeIntegration: false`，仅通过 `preload.js` 暴露 `window.api` |
| 打包 | electron-builder 26（需 Node 22），Windows NSIS / macOS dmg / Linux AppImage+deb，产物在 `dist/` |

```bash
npm install          # 装依赖（postinstall 会给 electron-builder 打补丁）
npm start            # 本地启动
npm run build        # 本地打包 Windows 安装包（需 Node 22），不动版本号
npm run build:mac    # 在 macOS 上打包 dmg（x64 + arm64）
npm run build:linux  # 在 Linux 上打包 AppImage + deb
npm run release      # 开发版去后缀定版，不自动打包
```

## 3. 目录职责

```
main.js                 # 主进程：窗口、托盘、开机自启、单实例锁、全部 IPC handler、提醒与监控调度、系统通知、更新检查/下载/安装
preload.js              # window.api（计划/脚本/监控/设置/更新等 invoke 方法与事件订阅 + platform）
assets/                 # 图标：icon.ico（9 尺寸）/ icon.png（窗口）/ tray.png + tray@2x.png（托盘）
src/db.js               # 建表 / 迁移 / 原子写 / 备份轮转 / 损坏恢复 / 查询封装
src/monitor.js          # WA_MONITOR 协议、PowerShell 执行器、监控调度 / 超时 / 防重入 / 进程树清理
src/notification.js      # 到期提醒文案（微信/桌面共用）+ 微信推送（openid + 通知网关）
src/update.js           # 版本更新：渠道/忽略版本存储、SemVer 比较、检查更新（client-release-hub v1）、下载与 sha256 校验，纯 Node
src/python-runner.js    # 执行计划绑定的 Python 脚本，流式回传 stdout
renderer/index.html     # 整个界面模板（Vue 模板写在这里）
renderer/renderer.js    # setup()：日期/列表/表单/状态/徽标/统计
renderer/style.css      # 样式（CSS 变量控制主题）
renderer/vue.global.dev.js  # 本地 Vue 3 全局构建，不装 node_modules 依赖
scripts/                # version.js（版本）、build.js（镜像+打包）、after-pack.js（写 exe 版本资源+图标）、make-icons.py（作图素材）
.github/workflows/build.yml  # GitHub Actions：ver/** 推开发包 artifacts，正式 tag 才发 Release
docs/releases/          # Release 公共安装提示 _install-notes.md 与各版本说明 <tag>.md
```

## 4. 数据模型

`plans` 表（时间一律存 `YYYY-MM-DD HH:MM`，字典序 = 时间序）：

| 字段 | 含义 | 谁在用 |
|---|---|---|
| `plan_date` | 所属日期（`start_at` 的派生值，仅在 `start_at` 缺失时兜底） | 兼容老数据 |
| `start_at` | 开始时间 | 何时起可见、是否「未开始」、能否勾完成 |
| `end_at` | **计划**结束时间，可空 | 是否逾期、是否提醒；监控任务到达后停止 |
| `completed_at` | **实际**完成时间，勾选或监控命中那一刻 | 可见区间右端点、「迟 N 天完成」 |
| `is_completed` / `notified` | 完成标记 / 已提醒标记 | 列表、调度 |
| `title` `description` `script_path` `script_args` | 内容与手动执行的 Python 脚本 | — |
| `task_type` | `normal` / `monitor` | 普通计划 / 后台监控 |
| `monitor_script` / `monitor_args` | PS1 判断脚本 / JSON 字符串数组参数 | 监控执行器 |
| `monitor_interval` / `monitor_timeout` | 检测间隔 30 秒 / 单次超时 60 秒 | 监控调度 |
| `monitor_paused` / `monitor_status` | 暂停标记 / `waiting` `running` `error` `success` `paused` | 调度与卡片状态 |
| `monitor_last_check_at` / `monitor_last_message` / `monitor_triggered_at` | 最近检测、脚本消息、触发时间 | 卡片与复盘 |

`settings` 表：`wx_openid`、`wx_notify_url`、`notify_before`（分钟，默认 120）、`sys_notify_enabled`（到期提醒是否同步弹桌面通知，默认 `1`）。

**`end_at` 和 `completed_at` 是两个独立属性，永远不要互相覆盖**：前者是计划、后者是事实，混用就没法复盘「逾期几天才做完」。

启动时 `migrateSchema()` 幂等迁移：补 `start_at`/`end_at`/`completed_at` 与全部 `monitor_*` 字段；把旧版 `end_at_auto=1` 的值搬回 `completed_at` 并清空 `end_at`；旧 `deadline_time` 合并进 `end_at`；旧默认提醒 15 分钟升到 120。老计划一律补为 `task_type='normal'`。

## 5. 可见性规则（最容易搞错的地方）

两套查询：`get-plans`（未完成）+ `get-done-plans`（已完成），前端把两段拼成一条扁平列表。

**关键：可见性分三种情形，区别在「右端点」**

| 情形 | 未完成 | 已完成 |
|---|---|---|
| 今天（实时清单） | `START_DATE <= 今天`（欠账常驻，逾期置顶） | `START_DATE <= 今天 <= max(end_at, completed_at)` |
| 过去的日期 | `START_DATE <= 该日期`（**不设右端点**） | `START_DATE <= 该日期 <= 实际完成日` |
| 未来的日期 | `START_DATE <= 该日期 <= end_at`（无 `end_at` 即无期限） | 同上，实际完成日 |

对应常量（`main.js`）：

- `PENDING_ON_DATE` —— 只看开始日，仅今天视图
- `PLANNED_ON_DATE` / `PLANNED_UNTIL` —— 计划区间，**只用于未来日期**
- `DONE_ON_DATE` / `VISIBLE_UNTIL` —— 取结束日与完成日的较晚者，**只用于今天视图**（保证完成后当天还能取消完成）
- `DONE_LIFE_END` —— 实际完成日，用于查阅视图的已完成项

三条容易踩的坑：

1. **过去不能按计划区间筛**。10/02 就该做完、至今没做的任务，查 10/07 必须在列表里（它那天确实欠着）；用 `PLANNED_ON_DATE` 会把它裁掉。
2. **未来不能按「存在」筛**。同一件事没有未来那天的安排，就不该出现在 11/05 的列表里，否则历史欠账把未来每天塞满。
3. **完成日不能把「已完成」提前拽回过去**。10/12 结束、10/27 才补完成的任务，查 10/20 显示的是它当时的状态（已完成划线 + 迟 N 天），不是「那天就完成了」，所以查阅视图的右端点必须用 `completed_at` 而不是 `max`。

## 6. 状态判定（纯前端，按真实时间）

`renderer/renderer.js` 的 `planState()`：已完成 → 逾期（`now > end_at`）→ 未开始（`now < start_at`）→ 进行中。逾期与未开始天然互斥，已完成优先级最高。

**状态与「当前查看哪个日期」完全无关**，一律用真实 `now`。日期只决定列表里出现哪些任务。翻到昨天，今天才逾期的任务照样标「逾期 25 天」；翻到下周，还没开始的照样标「未开始」。

前端按 `viewKind`（`today` / `past` / `future`）切换标题与提示文案：

- 今天 → 「今日待办」
- 过去 → 「M月D日 · 当日情况」+「查阅视角」角标
- 未来 → 「M月D日 · 当日安排」+「查阅视角」角标

## 7. 徽标（互斥，同时只出一个）

| 徽标 | 适用 | 规则 |
|---|---|---|
| `逾期 N 天` | 未完成且已过 `end_at` | 按自然日差，当天过期为「已逾期」 |
| `迟 N 天完成` | 已完成且 `completed_at` 晚于 `end_at` | 按自然日差，同日不显示 |
| `第 N/M 天` | 跨天区间任务、未逾期未完成 | M = 首尾都算的总天数，天然封顶 |
| `搁置 N 天 / 月 / 年` | 无结束时间的长期任务 | 1–6 天不显示，7–29 天「搁置 N 天」，30 天起「N 个月」，365 天起「N 年」 |

未开始的计划只显示「未开始」，不播报进度与搁置。

## 8. 操作约束

| 操作 | 条件 | 结果 |
|---|---|---|
| 勾选完成 | `now >= start_at` | 只写 `completed_at`，**不动 `end_at`**；返回 `lateDays` / `hasEnd` 供做提示 |
| 勾选完成 | `now < start_at` | 前端灰化 + 主进程返回 `{success:false, reason:'not-started'}`，绕不过去 |
| 取消完成 | 已完成 | 清 `completed_at`，并把 `notified` 重置为 0（否则以后永远收不到提醒） |
| 新增 / 编辑 | 任意 | `start_at`/`end_at` 都过 `normDateTime()`；`validateRange()` 拒绝 `end_at <= start_at`；`plan_date` 跟随 `start_at` 重算 |
| 编辑已完成计划把开始时间推到完成时间之后 | — | 自动把 `completed_at` 抬到新的开始时间，避免区间为空 |
| 监控命中 | 当前任务仍未完成、未暂停，且配置未变 | 先写 `completed_at` / `monitor_triggered_at` 并落库，再提交系统通知；**不改 `end_at`** |
| 手动完成 / 取消完成监控 | 任意完成状态 | 停止调度并保持暂停；取消完成不会自动恢复，必须明确点「恢复监控」 |
| 暂停 / 恢复 / 立即检测 | 未完成监控 | 暂停会取消在跑的脚本；恢复后立即进入调度；运行中拒绝重复检测 |
| 删除 | 任意 | 先停止监控进程树，再物理删除，无回收站 |

## 9. 统计口径（侧栏三卡）

恒定按**今天**算，与查看日期无关（非今天时侧栏标注「以下为今天的数据」）：

| 卡片 | 口径 |
|---|---|
| 待办 | 未完成且 `start_at <= 今天`（含逾期、含无结束时间） |
| 今日完成 | `completed_at` 的日期 = 今天（`DONE_AT_DATE`），老数据无完成时间时退回用 `end_at` 日期 |
| 已逾期 | 全部未完成且 `end_at < now`（跨天累积的欠账） |

`stats.total` 每轮都查但前端没用，留着当「累计完成」的口子。

## 10. 提醒、后台监控与托盘常驻

### 后台监控与系统通知

- 监控脚本只判断、不直接操作计划：退出码必须为 0，stdout 中恰好一条 `WA_MONITOR {"matched":false,"title":"...","message":"..."}`；`matched` 必须是布尔值，其它行可以是普通日志。非零退出、协议缺失/多条、非法 JSON、超时只记异常，不触发通知。
- `src/monitor.js` 用 `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File` 启动，`shell:false`、隐藏窗口；参数是 JSON 字符串数组，不用 shell 拼接。Windows PowerShell 5.1 会把无 BOM 的 PS1 按本地编码读取，含中文脚本必须保存为 **UTF-8 with BOM**。
- 检测间隔 5～3600 秒（默认 30），超时 5～300 秒（默认 60）；上一轮结束后才排下一轮。全局最多同时跑 2 个，单任务 Map 防重入。只在开始/结束时间内调度，无结束时间则持续到命中或暂停。
- 命中由主进程再次核验任务与配置，先更新完成状态并 `saveDB()`，再用 Electron 原生 `Notification` 弹 Windows 通知；通知失败不重新执行监控，点击通知只恢复主窗口，不抢前台。
- 编辑配置、暂停、删除、退出会取消旧运行并用 `taskkill /PID <pid> /T /F` 清进程树，旧回调不得再改库或通知。新增/编辑监控配置走 `validateMonitorConfig()`，主进程兜底校验。
- 新 IPC：`browse-monitor-script`、`check-monitor-now`、`set-monitor-paused`、`get-monitor-status`、`test-system-notify`；前端订阅 `monitor-event`。设置弹窗可独立测试系统通知。点击卡片上的监控脚本标签可滚动查看完整输出并选择复制；手动检测失败会自动展开错误详情。

### 版本更新检查

- 更新服务地址默认 `https://releases.myzhouye.com`（`WORK_ASSISTANT_UPDATE_BASE` 可覆盖），应用 `appId=work-assistant`；接口 `GET /api/v1/apps/work-assistant/releases/latest?platform=&arch=&channel=&current=`
- 渠道 `stable` / `dev` 由服务端隔离；客户端渠道偏好存 `userData/update-channel.json`，忽略版本存 `userData/update-muted.json`，与业务库分开
- 入口：顶栏渠道徽标（点击进设置）、设置弹窗「版本更新」块、托盘菜单「检查更新…」与「更新渠道」radio；切换渠道后立即按新渠道重查并清掉旧的「可更新」状态
- 启动约 6 秒后静默探一次，只有发现新版才推送界面；收在托盘时不强弹弹窗，打开界面后顶栏显示「v当前 → v新版 可更新」
- 更新弹窗展示版本号、平台/架构/大小/发布时间与说明，支持下载（进度、可取消、`.part` + sha256 校验）、跳过此版本、下载完后由用户确认打开安装程序；不做静默自动替换自己
- 安装包落 `userData/updates/<渠道>/`，主进程只允许打开/定位该目录内的文件

### 到期提醒（微信 + 桌面系统通知）

- 60 秒轮询 `checkAndNotify()`：只处理「未完成 + `notified = 0` + `end_at` 非空 + 距结束 0~`notify_before` 分钟」的任务
- 两个渠道互相独立：微信需配置 `wx_openid`，桌面通知受 `sys_notify_enabled` 控制；没配微信时桌面通知照样能单独工作
- 桌面通知走 Electron 原生 `Notification`（Windows 11 为右下角 toast），正文带「还剩多久」，点击后恢复主窗口并推 `notify-event { type:'focused' }`；Windows 启动时 `app.setAppUserModelId('com.assistant.work')`
- 任一渠道送达即写 `notified = 1`，同时向前端推 `notify-event`（带 `channels: { wx, system }`）；避免一个渠道失败时另一渠道每分钟重复弹窗
- 改 `end_at` 会重置 `notified = 0`，可重新触发；取消完成也会重置
- 已过结束时间的不补推

**已知局限**：错过时间窗口即永久静默（没有「有条任务错过了」的补偿提示）；新建任务若结束时间落在提醒窗口内会立刻推送（应从创建时刻起算）。

### 托盘常驻（关窗 ≠ 退出）

提醒依赖进程活着，所以关闭按钮改成收起：`close` 事件 `preventDefault()` + `hide()`，窗口实例不销毁（渲染层状态、脚本输出监听都留着，恢复是 `show()` 秒开）。真正退出只有托盘菜单「退出」→ `isQuitting = true`。

| 事件 | 走向 |
|---|---|
| `close`（`isQuitting = false` 且 `close_to_tray` 开 且 托盘可用） | 拦截 → `hideToTray()`，首次弹一次托盘气泡 |
| `close`（上面任一条件不满足） | 放行 → 窗口销毁 → `window-all-closed` → `app.quit()` |
| `before-quit` | `isQuitting = true`；首次先拦截退出并 `await monitorManager.stopAll()`，清理后再次 `app.quit()` |
| `will-quit` | 清 `notifyTimer`、`tray.destroy()`、`closeDB()` |

**生命周期红线**：`closeDB()` 与 `clearInterval` 必须挂在 `will-quit`，不能留在 `window-all-closed` —— 托盘常驻后「窗口全关」不再代表「要退出」，留在那儿库就一直不落盘。

托盘 tooltip 与菜单首项 = 「待办 N 项（逾期 M）」，口径同侧栏（`PENDING_ON_DATE` + `END_AT`），由 `startNotifyScheduler()` 的 60 秒节拍里调 `refreshTray()` 刷新（重建菜单，因为数字是动态的）。

托盘**建不起来就降级**：`createTray()` 返回 false 时，不静默启动、关窗直接退出、界面开关置灰。否则用户关掉窗口后再也找不到入口。

### 开机自启

`app.setLoginItemSettings()` 写 `HKCU\...\CurrentVersion\Run`：

| 场景 | 启动项 |
|---|---|
| 打包后 | `"<安装目录>\工作助手.exe"` |
| 打包后 + 静默 | `"<安装目录>\工作助手.exe" --hidden` |
| 开发模式 | `"<...>\electron.exe" "<项目目录>" [--hidden]` |

- **`openAsHidden` 只在 macOS 有效**，Windows 用自定义 `--hidden`，主进程读 `process.argv.includes('--hidden')`
- 开发模式的 execPath 是 electron.exe，必须把项目目录当参数传，否则开机起来是空壳 Electron
- 关闭时要按「带/不带 `--hidden`」各写一次 `false`，否则换过形态后注册表会残留旧项
- 启动时 `reconcileAutoLaunch()` 探一次注册表：重装/换目录后旧项指向不存在的 exe，系统不报错但再也不会自启，发现 `openAtLogin` 对不上就重写

设置项在 `settings` 表：`close_to_tray`（默认 `1`）、`auto_launch`（默认 `0`）、`auto_launch_hidden`（默认 `1`）。读的时候用「不等于 `0` / 等于 `1`」而不是布尔解析，老库没有这些 key 时才能落到正确默认值。

## 11. 数据安全与并发

| 机制 | 实现 | 位置 |
|---|---|---|
| 单实例锁 | 抢不到锁 → `app.quit()` + **模块顶层 `return`**（只 quit 不够，quit 是异步的，第二个实例仍会挂 IPC） | `main.js` 顶部 |

第二实例的 `second-instance` 事件统一走 `showMainWindow()`：窗口可能在托盘里藏着（`isVisible()` 为 false），只 `focus()` 是叫不出来的。
| 原子写 | 写 `.tmp` → `fsync` → `rename` 覆盖 | `db.writeAtomic()` |
| 备份轮转 | 每次启动 `main → bak1 → bak2 → bak3`（保留 3 份） | `db.rotateBackups()` |
| 损坏恢复 | 主库读不出（含「能打开但没有 plans 表」）→ 依次试 bak1~3；成功则写回主路径，坏文件改名 `assistant.db.corrupt`，启动时弹框告知 | `db.openWithFallback()` |
| 自动持久化 | 30 秒一次（`dirty` 为真才写），写失败保留 `dirty` 等下轮重试 | `db.initDB()` |

**陷阱：`db.export()` 会关闭并重开连接，`last_insert_rowid()` 之后归零。** 插入后要拿 id 的代码必须先取值再 `saveDB()`（`add-plan` 曾经因此恒返回 0）。

数据库路径：`app.getPath('userData')/assistant.db`。

## 12. Git、版本与打包

完整规范见 `docs/VERSIONING.md`，以下为必须守住的摘要：

- 远端 `origin` 为 GitHub；CI 由 `.github/workflows/build.yml` 驱动：
  - 推 `ver/**` → 三平台构建，仅出 Actions artifacts（14 天），**不建 Release**
  - 推正式版本 tag `v<x.y.z>`（无 `-`）→ 校验 tag == package.json version → 三平台构建 → GitHub Release
  - 推 `main` / 其它分支 → 不触发构建；`workflow_dispatch` → 仅 artifacts
- `main` 永远是最新正式版，不直接开发；当前活跃版本线为 `ver/1.2`（已发布 `1.2.2`，后续补丁留在该线），`ver/1.1` 已只读。新功能从最新 `main` 开下一条版本线；旧线保留但只读。
- 开发版为 `x.y.z-dev` / `x.y.z-dev.N`，只在版本线构建且不打标签；正式版为 `x.y.z`，发布时打附注标签并 `merge --no-ff` 回 `main`。`docs/releases/<tag>.md` 必须在打 tag 前提交，供 Release 正文拼接。
- 版本号唯一来源：`package.json` 的 `version`；`scripts/version.js` 提供 `show / patch / minor / major / dev / set / stamp / release`。数字位递增会开启 `-dev`，`dev` 递增开发轮次，`release` 只去后缀定版，不再自动打包。
- 版本写入必须同步 `package-lock.json` 根版本与 `packages[""].version`；脚本会校验版本线与目标版本匹配，并拒绝重复正式版标签。
- `npm run build` 前会 `stamp`，把版本 + 构建时间 + git 提交写入 `build-info.json`，主进程 `get-app-info` 会校验它与运行时版本一致，不一致则丢弃。
- 安装包命名：Windows `工作助手-v{版本}-Setup.exe`；macOS `工作助手-v{版本}-{x64|arm64}.dmg`；Linux `工作助手-v{版本}-x64.{AppImage|deb}`。开发版的 PE 数字版本去掉预发布后缀，字符串版本保留完整版本号。
- 切换分支前必须检查 `git status`，有改动先提交；不使用 stash，不做破坏性历史操作。
- **Windows 打包两个坑（已绕过，别改回去）**：
  1. `winCodeSign` 内含 macOS 符号链接，普通用户解压失败 → 已设 `signAndEditExecutable: false`，改用 `scripts/after-pack.js` + `resedit` 自己写版本资源
  2. 刚生成的 exe 可能被杀毒软件 / 电脑管家短暂锁住 → `after-pack.js` 有 6 次退避重试，`scripts/patch-electron-builder.js` 在 postinstall 时给 electron-builder 打补丁
- **图标同样要自己写**：rcedit 被禁用后 `win.icon` 只作用于 NSIS 安装包，exe 本体仍是 Electron 默认图标。`after-pack.js` 的 `writeIcon()` 读 `assets/icon.ico` 替换 exe 里**所有** `RT_GROUP_ICON` 组（不写死 ID=1，换 Electron 版本也不失效）。图标素材由 `scripts/make-icons.py` 从原图生成，改图重跑即可。
- 下载走 npmmirror 镜像（`scripts/build.js` 注入 `ELECTRON_BUILDER_BINARIES_MIRROR` / `ELECTRON_MIRROR`）；CI 中把这两个变量显式置空，走 GitHub 官方源。
- **macOS 无证书处理**：工作流设 `CSC_IDENTITY_AUTO_DISCOVERY=false`，`build.mac.identity` 为 `'-'` 做 ad-hoc 签名（防止 Apple Silicon 报「已损坏」）；未公证仍会被 Gatekeeper 拦一次，放行方式写在 `docs/releases/_install-notes.md`，发版正文会自动拼上。
- `package.json` 的 `build.files` 是白名单（含 `build-info.json`、`assets/**` 等），别把 `.workbuddy`、`docs`、`scripts` 之类塞进安装包；Linux 图标 `assets/icon-512.png`、macOS 图标 `assets/icon.icns` 由 `scripts/make-icons.py` 生成。

## 13. 怎么验证（不需要启动应用）

本项目的惯性做法是**静态断言**，而不是开窗口点：

1. `node --check main.js src/db.js src/monitor.js renderer/renderer.js preload.js`
2. **主进程口径**：用 `Module._resolveFilename` 把 `electron` 指到 mock（`ipcMain.handle` 把 handler 存进 Map，`app.getPath` 指向临时目录），再 `require('main.js')`，直接调 handler。数据用真实 sql.js，跑完删临时目录。
3. **渲染层口径**：用假 Vue 捕获 `setup()` 的返回值，直接调 `planState` / `rangeProgress` / `staleText` 等纯函数，注入固定 `now` 断言。
4. **模板**：`Vue.compile` 在本机 vm 沙箱里会因缺 DOM 解码能力失败，改用静态检查 —— div 开闭配对、模板调用的方法都在 `setup` 返回值里、`{{ }}` 里引用的标识符都已导出。
5. **托盘 / 自启**：mock 里补 `Tray`（记录 `setToolTip` / `setContextMenu` / `displayBalloon`）、`Menu.buildFromTemplate`（返回 `{ template }`，可直接读菜单项）、`nativeImage.createFromPath`、`app.setLoginItemSettings`（记录写入参数）与 `getLoginItemSettings`。断言点：tooltip 文案与待办数一致、菜单项齐全、`close` 被 `preventDefault`、`--hidden` 启动不 `show()`、自启参数含 `--hidden` 且带项目目录（开发模式）。

`renderer/test.html` 是手动打开的调试页，不参与断言。

**不要主动 `npm start` 或打包**：改动后只做语法与规则核查，构建与运行由用户发起。

## 14. 已知取舍与遗留

**P1 提醒可靠性**（下一轮重点）
- 错过时间窗口即永久静默，无「有条任务错过了」的提示
- 新建任务若结束时间落在提醒窗口内，下个周期立刻推送（应从创建时刻起算）
- 机器睡眠 / 休眠期间调度器不走，唤醒后不补发

**P2 冗余**
- `get-plans-by-date` + `preload.getPlansByDate` 无人调用，且自维护第三份可见性 SQL（口径已过时），改可见性规则时容易漏
- `stats.total` 查了不用
- `plan_date` 与 `start_at` 冗余（`plan_date` 现为派生值）

**P3 有意保留的取舍**
- 已完成任务在查阅视图只到完成日为止（做完就不再出现在之后的日子）
- 侧栏三卡恒按今天，与查阅视图的列表不同源（已在 UI 标注）
- 无搜索 / 筛选；逾期置顶会让长列表越来越难扫
- 托盘没有角标 / 数字徽章（Windows 托盘不支持），待办数只出现在 tooltip 与菜单首行
- 删除是物理删除，无撤销
- 「迟 N 天完成」与「完成 20:15」信息部分重叠

## 15. 改动时间线

### 2026-12-22

1. 1.2.2 补丁发布：修复 CI 发布步骤复用 OIDC token 导致大包上传超时后 `OIDC_INVALID` 的问题（每次上传前重新签发 token），包含 1.2.1 的客户端更新下载修复
2. 1.2.1 补丁发布：修复更新下载时 Vue 响应式对象无法通过 Electron IPC 克隆导致的 `An object could not be cloned.` 报错，下载前改传纯数据对象（上传 workflow token 过期导致发布不完整，由 1.2.2 接续）
3. 1.2.0 正式发布：定版 `1.2.0`、打 `v1.2.0` 标签触发三平台构建并自动发布 GitHub Release 与推送安装包到 client-release-hub
3. 版本进入 `1.2.0-dev.1`
4. 到期提醒新增桌面系统通知渠道：`sys_notify_enabled` 开关、`showSystemNotification` 支持点击聚焦计划、`AppUserModelId` 适配 Windows toast；微信与桌面通知解耦，通知设置弹窗与侧栏/表单提示同步展示已启用渠道
5. 接入 GitHub Actions 三平台自动构建：`ver/**` 推送只出开发包 artifacts（不发布），正式版本 tag（无 `-`）才走校验 + 三平台构建 + GitHub Release；新增 macOS ad-hoc 签名与 Gatekeeper 放行说明、Linux 打包配置及图标、Release 说明文档机制
6. 客户端接入通用发布中心版本更新：新增 `src/update.js`，支持 stable / dev 渠道隔离与切换、启动静默检查、手动检查、新版本弹窗、下载进度与 sha256 校验、跳过版本、打开安装包/所在文件夹；托盘与设置弹窗同步渠道选择

### 2026-11-23

1. 建立本地 Git 管控：`main` 对应 v1.1.0 正式版基线，补记附注标签 `v1.1.0`，当前版本线为 `ver/1.1`
2. 引入开发版 / 正式版语义与本地发布流程，版本脚本同步 lock，开发包兼容 PE 数字版本资源
3. `ver/1.2` 新增后台监控任务：`WA_MONITOR` 协议 + PowerShell 调度器 + Windows 原生通知；命中自动完成且只通知一次，支持间隔/超时、暂停/恢复、立即检测、防重入和退出清理；上传场景提供独立 `upload_monitor.ps1` 适配脚本

### 2026-10-27

1. 时间模型升级：新增 `start_at` / `end_at`，提醒改为结束前 2 小时
2. 任务从「当天可见」改为「区间可见 + 逾期常驻」
3. 「第 N 天」改为区间进度 `第 N/M 天`，长期任务改「搁置 N 天/月/年」
4. 拆分 `completed_at` 与 `end_at`；未开始的计划禁止勾完成；可见区间右端点取较晚者
5. 统计「已完成」改按 `completed_at` 统计，消除日期漂移
6. P0 加固：单实例锁、原子写 + 备份轮转 + 损坏恢复、写入校验、取消完成重置提醒
7. 状态与查看日期解耦（一律按真实时间）
8. 可见性三分：今天=实时清单 / 过去=存在即列出 / 未来=按计划区间
9. 架构调整：托盘常驻（关窗只 hide，`closeDB` 迁到 `will-quit`）+ 可选开机自启（`--hidden` 静默启动、启动时校准注册表路径）+ 自定义应用与托盘图标（`assets/`，`after-pack.js` 写进 exe）

详细排查过程见 `.workbuddy/memory/2026-10-27.md`。
