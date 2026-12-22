# 本地版本、分支与标签规范

本仓库托管在 GitHub（`origin`），并使用 GitHub Actions 自动构建开发包与正式发布包。版本号、分支、标签、CI 触发规则与发布产物必须能相互印证，不靠口头记忆。

## 1. 当前状态

- 最新正式版：**1.2.2**。
- 当前开发版：无（1.2.2 已发布；后续补丁在 `ver/1.2` 上按补丁流程开启 `1.2.3-dev`）。
- `main`：对应 `v1.2.2`，只承载最新正式版。
- 当前唯一活跃版本线：`ver/1.2`，承载 1.2.0 / 1.2.1 / 1.2.2 及后续 1.2.x 补丁；`ver/1.1` 已转为只读。
- `v1.1.0` 是 Git 初始化时对既有正式版的追溯性基线标签。
- 自动构建由 `.github/workflows/build.yml` 负责，触发规则见第 9 节。

## 2. 开发版与正式版

版本号采用 `MAJOR.MINOR.PATCH[-prerelease]`：

| 类型 | 格式 | 示例 | 用途 |
|---|---|---|---|
| 开发版 | `x.y.z-dev` | `1.2.0-dev` | 功能开发、补丁验证、本地试装 |
| 开发版轮次 | `x.y.z-dev.N` | `1.2.0-dev.2` | 需要区分同一目标版本的第 N 轮开发包 |
| 正式版 | `x.y.z` | `1.2.0` | 验证完成、功能冻结的定版 |

- `MAJOR`：不兼容变更；`MINOR`：向后兼容的新功能；`PATCH`：缺陷修复。
- 版本唯一来源是 `package.json` 的 `version`；脚本会同步 `package-lock.json` 根版本与 `packages[""].version`。
- 开发版可以覆盖同号本地安装包；需要区分轮次时再递增 `-dev.N`。
- 正式版不能覆盖重发。发现问题时递增 PATCH，发布下一个正式版。
- 只有无预发布后缀的正式版可以打 `v<x.y.z>` 标签；开发构建不打标签。

## 3. 分支模型

```text
main                  ●──────────────●              ← 仅最新正式版
                       \            /
ver/1.2                ●──●──●──────●               ← 开发、定版及 1.2.x 补丁
                         \  /
feat/xxx fix/yyy        ●●                         ← 短期工作分支
```

| 分支 | 职责 | 规则 |
|---|---|---|
| `main` | 最新正式版 | 不直接开发；只接收当前版本线的正式发布合并 |
| `ver/<x.y>` | 一条版本线 | 分支名只含 x.y；当前最新一条活跃，补丁不换分支 |
| `feat/<描述>` | 新功能短分支 | 从当前版本线拉出，完成后合回 |
| `fix/<描述>` | 缺陷修复短分支 | 从当前版本线拉出，完成后合回 |
| `docs/`、`chore/`、`refactor/` | 文档、工具、无行为变更重构 | 完成后合回当前版本线 |

分支名只用小写字母、数字、连字符与 `/`。遵守以下约束：

1. 同一时刻只维护最新版本线；开启 `ver/1.2` 后，`ver/1.1` 即转为只读。
2. 新版本线必须从最新 `main` 创建，不从旧版本线末端创建。
3. 旧版本线及已有标签永久保留，但不新增提交、构建或标签。
4. 不设 `hotfix/`；旧版问题在当前最新版本线确认并修复。
5. 切换分支前检查 `git status`，有改动时先提交，不使用 stash。

## 4. 版本命令

```bash
npm run version:show       # 查看版本、Git 提交和构建信息
npm run version:patch      # 1.1.0 → 1.1.1-dev，开启补丁开发
npm run version:minor      # 1.1.0 → 1.2.0-dev，开启功能开发
npm run version:major      # 1.1.0 → 2.0.0-dev，开启不兼容变更
npm run version:dev        # 1.1.1-dev → 1.1.1-dev.1，开发轮次 +1
npm run version:set 1.2.0-dev  # 精确指定版本，仅作兜底
npm run release            # 1.1.1-dev.1 → 1.1.1，只定版，不打包
npm run build              # 按当前版本本地打包，不改版本号
```

- 数字位递增和定版应在匹配的 `ver/x.y` 上执行；`main` 上禁止修改版本号。
- 正式版不能直接执行 `version:dev`；先通过 `patch / minor / major` 开启下一轮开发。
- 若目标正式版标签已存在，`release` 会拒绝执行。
- 脚本不自动提交、打标签或合并分支。

## 5. 开启新版本线

新功能开启 `ver/1.2`；不兼容变更则使用相应的 MAJOR 和分支名。示例：

```bash
git checkout main
git status --short
git checkout -b ver/1.2
npm run version:minor
git add package.json package-lock.json
git commit -m "chore: 开启 1.2.0 开发"
```

开启后，上一条版本线立即停止维护。较大的改动使用短期工作分支：

```bash
git checkout -b feat/example ver/1.2
# 提交功能改动
git checkout ver/1.2
git merge --no-ff feat/example -m "feat: 合入 example"
```

## 6. 开发版构建

在当前版本线上提交代码后再构建，使 `build-info.json` 记录准确的提交与分支：

```bash
npm run version:dev        # 可选：需要区分开发轮次时执行
# 若执行了上一命令，先提交 package.json 与 package-lock.json
npm run build              # 本地只打当前平台（Windows）；CI 用 build:win / build:mac / build:linux
```

**GitHub Actions 开发包**：把提交推到当前版本分支 `ver/x.y` 即可，CI 自动跑三平台构建并把安装包上传为 Actions artifacts（保留 14 天），**不打标签、不发 Release**。手动去 Actions 页 Run workflow 也可以构建任意分支，同样只出 artifacts。

本地打包需要 Node 22（electron-builder 26 依赖 ESM-only 包），CI 已固定使用 Node 22。

开发版安装包文件名会带 `-dev` 或 `-dev.N`，只用于验证，不打标签。

## 7. 补丁迭代

当前版本线发布正式版后，补丁仍留在该分支。以下以 `ver/1.2` 发布 1.2.0 后为例：

```bash
git checkout ver/1.2
git status --short
npm run version:patch      # 1.2.0 → 1.2.1-dev
git add package.json package-lock.json
git commit -m "chore: 开启 1.2.1 补丁开发"
```

修复可走 `fix/<描述>` 短分支，再合回 `ver/1.2`。功能变更不能混入补丁版本线。

## 8. 正式发布

前置条件：功能冻结、验证通过、当前位于匹配的版本线、工作区干净。以下以 `1.2.0-dev.2 → 1.2.0` 为例：

```bash
# 1. 定版并创建独立发布提交
git checkout ver/1.2
npm run release
git add package.json package-lock.json docs/releases
git commit -m "chore(release): 1.2.0"

# 2. 补齐发布说明并提交（必须在打 tag 之前随版本一起提交）
#    docs/releases/v1.2.0.md + 公共文件 docs/releases/_install-notes.md

# 3. 推送版本线（可选：触发一次三平台开发构建，仅产出 artifacts）
git push origin ver/1.2

# 4. 为发布提交创建并推送附注标签（← 这一步才触发正式版构建 + GitHub Release）
git tag -a v1.2.0 -m "工作助手 1.2.0"
git push origin v1.2.0

# 5. 合并回 main，使 main 与最新正式版同步（推送 main 不会触发构建）
git checkout main
git merge --no-ff ver/1.2 -m "chore(release): 合并 ver/1.2 发布 1.2.0"
git push origin main

# 6. 校验发布提交已进入 main
git merge-base --is-ancestor v1.2.0 main
```

CI 会把 tag 与 `package.json` 的 `version` 做严格比对，不一致直接失败；构建完成后只对**无预发布后缀的正式版本 tag** 创建 GitHub Release。发布后，`main` 的 `package.json` 版本必须与最新正式版标签一致。标签不可移动、删除或重打；发布有问题时向前递增 PATCH。

Release 正文由 `docs/releases/_install-notes.md`（各平台首次安装/安全放行提示）与 `docs/releases/<tag>.md`（本版本说明）拼接；版本说明缺失时只告警，不阻断发布。

## 9. GitHub Actions 自动构建与发布

工作流：`.github/workflows/build.yml`。

| 动作 | 触发结果 |
|---|---|
| 主动推送**正式版本** tag `v<x.y.z>`（无 `-`） | 校验 tag == package.json version → 三平台构建 → 生成 GitHub Release 并上传全部安装包 |
| 推送预发布 tag（含 `-`） | 三平台构建 → 仅 Actions artifacts，**不发 Release** |
| 推送 `ver/**` 版本分支 | 三平台构建 → 仅 Actions artifacts（保留 14 天），**不发 Release** |
| 推送 `main` / 其它分支 | **不触发任何构建** |
| 手动 Run workflow | 任意分支三平台构建 → 仅 artifacts |

构建矩阵与产物：

| 平台 | Runner | 目标 | 产物文件 |
|---|---|---|---|
| Windows | `windows-latest` | NSIS x64 | `工作助手-v<版本>-Setup.exe` |
| macOS | `macos-15-intel` | dmg x64 + arm64 | `工作助手-v<版本>-x64.dmg`、`工作助手-v<版本>-arm64.dmg` |
| Linux | `ubuntu-latest` | AppImage + deb x64 | `工作助手-v<版本>-x64.AppImage`、`工作助手-v<版本>-x64.deb` |

- Node 使用 22（electron-builder 26 依赖 Node 22 的 ESM-only 依赖），Linux runner 安装 `libopenjp2-tools`；CI 中 Electron 与 electron-builder 下载源走官方 GitHub（`scripts/build.js` 的 npmmirror 默认值在 CI 显式置空）。
- macOS 使用 `macos-15-intel` 而不是 `macos-latest`：后者是 arm64 托管 runner，容量紧张时可能长时间排队甚至被取消（`The job was not acquired by Runner`）；Intel 宿主同样可以交叉打包 x64 + arm64 两个 dmg。
- **macOS 签名处理**：无 Apple 开发者证书时，工作流设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`，`package.json` 的 `build.mac.identity` 为 `'-'` 做 ad-hoc 签名，避免 Apple Silicon 上因完全未签名导致「已损坏」；但未公证的包经浏览器下载仍会被 Gatekeeper 拦截，首次放行步骤写在 `docs/releases/_install-notes.md` 与 Release 正文中。
- Windows 沿用 `signAndEditExecutable: false` + `afterPack` 自写图标/版本资源 + `postinstall` 重试补丁；未签名包首次运行会有 SmartScreen 提示。
- 当前项目功能以 Windows 为主（后台监控依赖 PowerShell、开机自启/托盘按 Windows 设计），macOS / Linux 为基础可用/实验性支持。
