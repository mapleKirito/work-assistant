#!/usr/bin/env node
/**
 * 让 electron-builder 写 exe 更皮实（幂等，postinstall 自动执行）。
 *
 * 背景：electron-builder 在 beforeCopyExtraFiles 里把 electron.exe rename 成
 * <产品名>.exe 后，立刻用 fs.writeFile 写回，用于注入 asar 完整性资源。
 * 本机上这一步会稳定失败：
 *   UNKNOWN: unknown error, open '...\工作助手.exe'
 * 原因是安全软件（腾讯电脑管家）正在扫描这个刚生成的 188MB exe，持有独占锁。
 *
 * electron-builder 没有暴露关闭开关（platformPackager.doPack 的
 * disableAsarIntegrity 参数恒为 false，只有 "asar": false 才能绕过，
 * 但那会改变打包结构），所以在编译产物上打补丁：
 *   1. 写入失败时退避重试 6 次；
 *   2. 仍然失败则跳过注入并告警，不阻断打包。
 *      代价只是 exe 里少了 ELECTRONASAR 完整性资源，对本应用无实际影响。
 */

const fs = require('fs');
const path = require('path');

const TARGET = path.join(
  __dirname, '..', 'node_modules',
  'app-builder-lib', 'out', 'electron', 'electronWin.js'
);

const MARK = '__retryWrite';

const ORIGINAL = [
  '    await (0, promises_1.writeFile)(executablePath, Buffer.from(executable.generate()));',
  '    builder_util_1.log.info({ executablePath: builder_util_1.log.filePath(executablePath) }, "updating asar integrity executable resource");'
].join('\n');

const PATCHED = [
  `    const ${MARK}Buf = Buffer.from(executable.generate());`,
  `    let ${MARK}Err = null;`,
  '    for (let attempt = 1; attempt <= 6; attempt++) {',
  '        try {',
  `            await (0, promises_1.writeFile)(executablePath, ${MARK}Buf);`,
  `            ${MARK}Err = null;`,
  '            break;',
  '        }',
  '        catch (e) {',
  `            ${MARK}Err = e;`,
  '            builder_util_1.log.warn({ attempt, code: e.code, syscall: e.syscall }, `写入 exe 失败（第 ${attempt}/6 次），1 秒后重试`);',
  '            await new Promise(r => setTimeout(r, 700 * attempt));',
  '        }',
  '    }',
  `    if (${MARK}Err != null) {`,
  '        builder_util_1.log.warn({ executablePath: builder_util_1.log.filePath(executablePath) }, "asar integrity 注入被系统拒绝，已跳过（不影响打包与运行）");',
  '    }',
  '    builder_util_1.log.info({ executablePath: builder_util_1.log.filePath(executablePath) }, "updating asar integrity executable resource");'
].join('\n');

if (!fs.existsSync(TARGET)) {
  console.log('[patch] 未找到 app-builder-lib（跳过，通常表示还没装依赖）');
  process.exit(0);
}

const src = fs.readFileSync(TARGET, 'utf8');

if (src.includes(`${MARK}Buf`)) {
  console.log('[patch] electron-builder 已打过补丁，跳过');
  process.exit(0);
}

if (!src.includes(ORIGINAL)) {
  console.error('[patch] 目标代码与预期不一致，未打补丁。');
  console.error('[patch] 若刚升级过 electron-builder，请检查 electronWin.js 的写入逻辑后更新本脚本。');
  process.exit(0);
}

fs.writeFileSync(TARGET, src.replace(ORIGINAL, PATCHED), 'utf8');
console.log('[patch] 已为 electron-builder 的 exe 写入加上重试与降级');
