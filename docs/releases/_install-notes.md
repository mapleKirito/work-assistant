<!-- 公共片段：拼进每个 GitHub Release 正文的开头。只放与具体版本无关的通用安装放行提示，别写版本变更内容。 -->

## macOS 用户请先看这里

本项目没有 Apple 开发者证书，macOS 安装包**未做 Developer ID 签名与公证**。构建侧已做 ad-hoc 签名（`mac.identity: '-'`），保证 Apple Silicon（arm64）二进制有效、不会提示「已损坏」；但浏览器下载的 DMG 仍会带上 `com.apple.quarantine` 隔离属性，首次打开会被 Gatekeeper 拦截（提示「无法打开，因为无法验证开发者」，只有「移到废纸篓」「取消」两个按钮），**右键「打开」也绕不过**。这是未公证应用的正常拦截，不是安装包损坏。

把 DMG 里的 `工作助手.app` 拖进「应用程序」后，任选其一放行：

- 终端执行：`xattr -cr /Applications/工作助手.app`
- 或：系统设置 → 隐私与安全性 → 底部点「仍要打开」

放行一次即可，之后正常双击打开。Apple Silicon 选 `arm64`，Intel 选 `x64`。

## Windows 用户

首次运行如遇 SmartScreen 提示，点「更多信息 → 仍要运行」即可。

## Linux 用户

- `AppImage`：下载后执行 `chmod +x 工作助手-*.AppImage` 再双击运行。
- `deb`：执行 `sudo apt install ./工作助手-*.deb` 安装。

## 平台能力说明

后台监控依赖 PowerShell 判断脚本，开机自启与托盘行为以 Windows 为主；macOS / Linux 提供基础界面与到期提醒能力，Windows 专属功能（后台监控、开机自启等）在非 Windows 平台上不可用。
