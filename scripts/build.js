#!/usr/bin/env node
/**
 * 打包入口：给 electron-builder 注入国内镜像后调用它。
 *
 * 为什么需要这层包装：electron-builder 打包时要从 GitHub Releases 下载辅助二进制
 * （winCodeSign 用于把产品名/版本写进 exe 属性，nsis 用于生成安装包），
 * 国内直连 github.com 经常超时（connectex 10060）。
 *
 * 处理方式：
 *   - 默认指向 npmmirror 镜像；
 *   - 若外部已设置同名环境变量则优先使用（便于临时切回官方源）；
 *   - 设成空字符串即回到官方源：ELECTRON_BUILDER_BINARIES_MIRROR= npm run build
 *
 * 用法：node scripts/build.js --win
 */

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');

const MIRRORS = {
  // 辅助二进制：winCodeSign / nsis / nsis-resources / 7zip
  ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
  // Electron 预编译包（electron-vXX-win32-x64.zip）
  ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/'
};

const env = { ...process.env };
for (const [key, value] of Object.entries(MIRRORS)) {
  // 只有未设置时才填默认值；显式设空串表示「用官方源」，这里也跳过
  if (env[key] === undefined) env[key] = value;
}

if (!require('fs').existsSync(CLI)) {
  console.error(`\n[build] 找不到 electron-builder，请先执行 npm install\n`);
  process.exit(1);
}

console.log('\n[build] 下载源：');
console.log(`  winCodeSign / nsis : ${env.ELECTRON_BUILDER_BINARIES_MIRROR || '官方 GitHub（未镜像）'}`);
console.log(`  Electron 预编译包   : ${env.ELECTRON_MIRROR || '官方 GitHub（未镜像）'}`);

const args = process.argv.slice(2);
const res = spawnSync(process.execPath, [CLI, ...args], {
  cwd: ROOT,
  stdio: 'inherit',
  env
});

if (res.error) {
  console.error(`\n[build] 启动 electron-builder 失败：${res.error.message}\n`);
  process.exit(1);
}

if (res.status !== 0) {
  console.error('\n[build] 打包失败，按报错类型处理：');
  console.error('  A. 报 connect timeout / dial tcp（连不上 GitHub）');
  console.error(`     · 确认镜像可达：curl -I ${MIRRORS.ELECTRON_BUILDER_BINARIES_MIRROR}winCodeSign-2.6.0/winCodeSign-2.6.0.7z`);
  console.error('     · 换其他镜像：ELECTRON_BUILDER_BINARIES_MIRROR=<镜像地址>/ npm run build');
  console.error('  B. 报 UNKNOWN / open ...工作助手.exe（写 exe 失败）');
  console.error('     · 多为杀毒软件正在扫描刚生成的 exe，等几秒重跑一次');
  console.error('     · 仍失败则把 dist 目录加入杀软排除项，或删掉 dist\\win-unpacked 后重试');
  console.error('  C. 想先跳过 exe 版本资源写入：build.win.signAndEditExecutable 改为 false\n');
  process.exit(res.status === null ? 1 : res.status);
}

process.exit(0);
