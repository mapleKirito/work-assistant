#!/usr/bin/env node
/**
 * 版本号管理脚本
 *
 * 版本唯一来源是 package.json 的 version 字段（必须符合 semver）。
 * 本脚本负责：查看版本、开启开发版、递增开发轮次、正式定版、打包前写入构建信息。
 *
 * 用法：
 *   node scripts/version.js                        查看当前版本与构建信息
 *   node scripts/version.js patch|minor|major      开启下一轮开发（结果带 -dev）
 *   node scripts/version.js dev                    递增开发版序号（-dev.N）
 *   node scripts/version.js set 1.2.3-dev          指定精确版本号
 *   node scripts/version.js release                去掉预发布后缀，定版（不打包）
 *   node scripts/version.js stamp                  写入 build-info.json（prebuild 自动调用）
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const LOCK_PATH = path.join(ROOT, 'package-lock.json');
const BUILD_INFO_PATH = path.join(ROOT, 'build-info.json');

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function fail(msg) {
  console.error(`\n[version] 失败：${msg}\n`);
  process.exit(1);
}

function readPkg() {
  try {
    return JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  } catch (e) {
    fail(`读取 package.json 出错：${e.message}`);
  }
}

function writePkg(pkg) {
  fs.writeFileSync(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

  if (!fs.existsSync(LOCK_PATH)) return;
  try {
    const lock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    lock.version = pkg.version;
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = pkg.version;
    }
    fs.writeFileSync(LOCK_PATH, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  } catch (e) {
    fail(`同步 package-lock.json 出错：${e.message}`);
  }
}

function readBuildInfo() {
  try {
    return JSON.parse(fs.readFileSync(BUILD_INFO_PATH, 'utf8'));
  } catch {
    return null;
  }
}

/** 读取 git 信息，仓库不存在时返回 null 而不报错 */
function gitInfo() {
  const run = (cmd) => {
    try {
      const out = execSync(cmd, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
      return out || null;
    } catch {
      return null;
    }
  };

  const commit = run('git rev-parse --short HEAD');
  if (!commit) return { commit: null, branch: null, dirty: null };

  const status = run('git status --porcelain');
  return {
    commit,
    branch: run('git rev-parse --abbrev-ref HEAD'),
    dirty: status !== null && status.length > 0
  };
}

function electronVersion() {
  try {
    return require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version;
  } catch {
    return null;
  }
}

function assertSemver(version, what) {
  if (!SEMVER_RE.test(version)) {
    fail(`${what}不是合法 semver（应形如 1.2.3），当前值："${version}"`);
  }
}

/** 数字位递增用于开启下一轮开发，统一进入 -dev 状态 */
function nextVersion(version, kind) {
  assertSemver(version, 'package.json 里的 version ');
  const m = SEMVER_RE.exec(version);
  let major = Number(m[1]);
  let minor = Number(m[2]);
  let patch = Number(m[3]);

  if (kind === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (kind === 'minor') {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }

  return `${major}.${minor}.${patch}-dev`;
}

function nextDevVersion(version) {
  assertSemver(version, 'package.json 里的 version ');
  const m = SEMVER_RE.exec(version);
  if (!m[4]) fail(`v${version} 已是正式版；请先用 patch / minor / major 开启下一轮开发`);

  const dev = /^dev(?:\.(\d+))?$/.exec(m[4]);
  if (!dev) fail(`仅支持递增 -dev 开发版，当前为 v${version}`);

  const round = dev[1] ? Number(dev[1]) + 1 : 1;
  return `${m[1]}.${m[2]}.${m[3]}-dev.${round}`;
}

function stableVersion(version) {
  assertSemver(version, 'package.json 里的 version ');
  const m = SEMVER_RE.exec(version);
  if (!m[4]) fail(`v${version} 已是正式版，无需重复定版`);
  return `${m[1]}.${m[2]}.${m[3]}`;
}

function assertVersionLine(version) {
  let branch;
  try {
    branch = execSync('git rev-parse --abbrev-ref HEAD', {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString().trim();
  } catch {
    return;
  }

  if (branch === 'main') fail('main 只承载正式版，请切换到当前 ver/x.y 版本线再改版本号');
  const line = /^ver\/(\d+)\.(\d+)$/.exec(branch);
  if (!line) return;

  const m = SEMVER_RE.exec(version);
  if (line[1] !== m[1] || line[2] !== m[2]) {
    fail(`当前分支 ${branch} 与目标版本 v${version} 不匹配`);
  }
}

function assertTagAvailable(version) {
  try {
    const tag = execSync(`git tag --list v${version}`, {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString().trim();
    if (tag) fail(`正式版标签 v${version} 已存在，不允许覆盖重发`);
  } catch (e) {
    if (e.message && e.message.includes('正式版标签')) throw e;
  }
}

/** dist 里该版本的安装包是否已存在，用于提示「本次会覆盖」 */
function existingArtifact(version) {
  const pkg = readPkg();
  const name = (pkg.build && pkg.build.productName) || pkg.name;
  const file = path.join(ROOT, 'dist', `${name}-v${version}-Setup.exe`);
  return fs.existsSync(file) ? file : null;
}

/* ---------------- 命令 ---------------- */

function show() {
  const pkg = readPkg();
  const info = readBuildInfo();
  const git = gitInfo();

  const line = (k, v) => {
    // 中文按 2 列宽计算，保证多行对齐
    const width = [...k].reduce((n, ch) => n + (/[\u4e00-\u9fa5\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
    console.log(`  ${k}${' '.repeat(Math.max(2, 12 - width))}${v}`);
  };

  console.log(`\n${pkg.build && pkg.build.productName ? pkg.build.productName : pkg.name} 版本信息\n`);
  line('版本', `v${pkg.version}`);
  line('包名', pkg.name);

  if (info) {
    line('构建时间', info.buildTime + (info.version !== pkg.version ? '  （⚠ 与当前版本不一致，已失效）' : ''));
    line('构建提交', info.gitCommit || '-');
  } else {
    line('构建信息', '尚未打包（无 build-info.json）');
  }

  line('git', git.commit ? `${git.commit} @ ${git.branch}${git.dirty ? '（有未提交改动）' : ''}` : '未初始化仓库');
  line('环境', `node ${process.versions.node} / electron ${electronVersion() || '未安装'}`);

  console.log('\n常用命令：');
  console.log('  npm run version:patch   开启补丁开发   1.1.0 → 1.1.1-dev');
  console.log('  npm run version:minor   开启功能开发   1.1.0 → 1.2.0-dev');
  console.log('  npm run version:dev     开发轮次 +1    1.1.1-dev → 1.1.1-dev.1');
  console.log('  npm run release         正式定版       1.1.1-dev.1 → 1.1.1');
  console.log('  npm run build           只打包，不改版本号\n');
}

function bump(kind) {
  const pkg = readPkg();
  const prev = pkg.version;
  const next = nextVersion(prev, kind);
  assertVersionLine(next);
  pkg.version = next;
  writePkg(pkg);

  console.log(`\n[version] v${prev} → v${next}（已开启开发版，未打包）`);
  console.log('下一步：提交版本变更后开始开发；需要开发包时执行 npm run build\n');
}

function dev() {
  const pkg = readPkg();
  const prev = pkg.version;
  const next = nextDevVersion(prev);
  assertVersionLine(next);
  pkg.version = next;
  writePkg(pkg);

  console.log(`\n[version] v${prev} → v${next}（仅改版本号，未打包）\n`);
}

function setVersion(next) {
  if (!next) fail('用法：node scripts/version.js set 1.2.3-dev');
  assertSemver(next, '传入的版本号 ');
  assertVersionLine(next);

  const pkg = readPkg();
  const prev = pkg.version;
  pkg.version = next;
  writePkg(pkg);

  console.log(`\n[version] v${prev} → v${pkg.version}\n`);
}

function stamp() {
  const pkg = readPkg();
  assertSemver(pkg.version, 'package.json 里的 version ');

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const buildTime =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  const git = gitInfo();

  const info = {
    version: pkg.version,
    productName: (pkg.build && pkg.build.productName) || pkg.name,
    buildTime,
    buildTimestamp: now.getTime(),
    gitCommit: git.commit,
    gitBranch: git.branch,
    gitDirty: git.dirty,
    electron: electronVersion(),
    node: process.versions.node,
    platform: `${process.platform}-${process.arch}`
  };

  try {
    fs.writeFileSync(BUILD_INFO_PATH, JSON.stringify(info, null, 2) + '\n', 'utf8');
  } catch (e) {
    fail(`写入 build-info.json 失败：${e.message}`);
  }

  console.log(`[version] 构建信息已写入 v${info.version} @ ${buildTime}${info.gitCommit ? ' (' + info.gitCommit + ')' : ''}`);

  if (existingArtifact(info.version)) {
    console.log(`[version] 提示：dist 中已有 v${info.version} 的安装包，本次会覆盖；正式版不允许覆盖重发`);
  }
}

/** 正式定版：只去掉预发布后缀；提交、构建、标签与合并由人按规范执行 */
function release(arg) {
  if (arg) fail('release 不接受参数；数字位递增请使用 patch / minor / major');

  const pkg = readPkg();
  const prev = pkg.version;
  const next = stableVersion(prev);
  assertVersionLine(next);
  assertTagAvailable(next);

  pkg.version = next;
  writePkg(pkg);

  console.log(`\n[version] v${prev} → v${next}（正式定版，尚未打包）`);
  console.log('下一步：提交定版变更 → npm run build → 打标签 → 合并回 main');
  console.log('完整流程见 docs/VERSIONING.md\n');
}

/* ---------------- 入口 ---------------- */

const [cmd, arg] = process.argv.slice(2);

switch (cmd) {
  case undefined:
  case 'show':
    show();
    break;
  case 'patch':
  case 'minor':
  case 'major':
    bump(cmd);
    break;
  case 'dev':
    dev();
    break;
  case 'set':
    setVersion(arg);
    break;
  case 'release':
    release(arg);
    break;
  case 'stamp':
    stamp();
    break;
  default:
    fail(`未知命令 "${cmd}"，可用：show | patch | minor | major | dev | set <x.y.z[-dev.N]> | release | stamp`);
}
