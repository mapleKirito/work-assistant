/**
 * electron-builder afterPack 钩子：给 Windows 主程序写入版本资源与图标。
 *
 * 为什么不用内置的 signAndEditExecutable：
 * 它依赖 winCodeSign（内含 rcedit）的 winCodeSign-2.6.0.7z，而该包里有 macOS 的
 * dylib 符号链接。Windows 上普通用户（未开启开发者模式）没有创建符号链接的特权，
 * 7-Zip 解压时就会失败：
 *   ERROR: Cannot create symbolic link : 客户端没有所需的特权 ... libcrypto.dylib
 * 导致整个打包中断。
 *
 * 这里改用纯 JS 的 resedit 直接读写 PE 资源，效果等价：
 * 产品名、文件/产品版本、公司、版权都写进 exe 属性。
 * 图标也一并在这里写 —— 关掉 signAndEditExecutable 之后 rcedit 不再介入，
 * package.json 里的 win.icon 只够安装包用，exe 本身的图标必须自己塞。
 */

const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const { appOutDir, packager } = context;
  const exeName = `${packager.appInfo.productFilename}.exe`;
  const exePath = path.join(appOutDir, exeName);

  if (!fs.existsSync(exePath)) {
    console.warn(`[afterPack] 未找到 ${exePath}，跳过版本资源写入`);
    return;
  }

  const version = packager.appInfo.version;
  const numericVersion = version.split('-')[0];
  const data = fs.readFileSync(exePath);
  const exe = ResEdit.NtExecutable.from(data, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (viList.length === 0) {
    console.warn('[afterPack] exe 中没有版本资源，跳过');
    return;
  }

  const vi = viList[0];
  const translations = vi.getAllLanguagesForStringValues();
  const lang = translations[0] || { lang: 1033, codepage: 1200 };

  vi.setFileVersion(numericVersion, lang.lang);
  vi.setProductVersion(numericVersion, lang.lang);
  vi.setStringValues(lang, {
    ProductName: packager.appInfo.productName,
    FileDescription: packager.appInfo.productName,
    CompanyName: 'maple',
    LegalCopyright: packager.appInfo.copyright || '',
    OriginalFilename: exeName,
    InternalName: packager.appInfo.productFilename,
    FileVersion: version,
    ProductVersion: version
  });

  vi.outputToResourceEntries(res.entries);

  writeIcon(res);

  res.outputResource(exe);

  const out = Buffer.from(exe.generate());
  // exe 刚被重写过，安全软件可能正在扫描，写入失败时退避重试几次
  let lastErr = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      fs.writeFileSync(exePath, out);
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      console.warn(`[afterPack] 写入 exe 失败（第 ${attempt}/6 次）：${e.code} ${e.message}`);
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }

  if (lastErr) {
    throw new Error(`[afterPack] 无法写入版本资源：${lastErr.message}`);
  }

  console.log(`[afterPack] 已写入版本资源：${packager.appInfo.productName} v${version}（${exeName}）`);
};

/**
 * 把 assets/icon.ico 写进 exe 的图标资源。
 *
 * Electron 自带一组图标（实测 id=1 / lang=1033，含 16~256 四个尺寸），
 * 这里按「读到的所有图标组」替换而不是写死 id —— 换 Electron 版本后 ID 变了也不会失效。
 */
function writeIcon(res) {
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.ico');
  if (!fs.existsSync(iconPath)) {
    console.warn(`[afterPack] 未找到 ${iconPath}，exe 沿用默认图标`);
    return;
  }

  try {
    const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
    const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
    const icons = iconFile.icons.map((i) => i.data);

    for (const group of groups) {
      ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
        res.entries,
        group.id,
        group.lang,
        icons
      );
    }

    console.log(`[afterPack] 已写入图标：${groups.length} 组 × ${icons.length} 个尺寸`);
  } catch (e) {
    // 图标失败不该中断打包，但必须留下明确痕迹
    console.warn('[afterPack] 图标写入失败，exe 沿用默认图标:', e.message);
  }
}
