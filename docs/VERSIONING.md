# 本地版本、分支与标签规范

本仓库只维护本地 Git 历史。版本号、分支和标签必须能相互印证，不靠口头记忆。

## 1. 当前状态

- 最新正式版：**1.1.0**。
- 当前开发版：**1.2.0-dev**。
- `main`：对应 `v1.1.0`，只承载最新正式版。
- 当前唯一活跃版本线：`ver/1.2`，承载 1.2.0 的功能开发；`ver/1.1` 已转为只读。
- `v1.1.0` 是 Git 初始化时对既有正式版的追溯性基线标签。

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
npm run build
```

开发版安装包文件名会带 `-dev` 或 `-dev.N`，只用于本地验证，不打标签。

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
git add package.json package-lock.json
git commit -m "chore(release): 1.2.0"

# 2. 在发布提交上本地构建并验证
npm run build

git status --short

# 3. 为发布提交创建附注标签
git tag -a v1.2.0 -m "工作助手 1.2.0"

# 4. 合并回 main，使 main 与最新正式版同步
git checkout main
git merge --no-ff ver/1.2 -m "chore(release): 合并 ver/1.2 发布 1.2.0"

# 5. 校验发布提交已进入 main
git merge-base --is-ancestor v1.2.0 main
```

发布后，`main` 的 `package.json` 版本必须与最新正式版标签一致。标签不可移动、删除或重打；发布有问题时向前递增 PATCH。
