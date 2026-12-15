/**
 * Windows 解包目录 → zip 分发包。
 * 用法：node scripts/pack-win-zip.cjs <arch> [--release-only]   （arch: x64 | arm64）
 * - 把 release/win-<arch>-unpacked 压缩为 release/DeepSeekPet-<版本>-win-<arch>.zip
 *   （zip 内顶层文件夹命名为 DeepSeekPet-<版本>-win-<arch>/，解压即见清晰结构）
 * - 默认再复制到 ../../pack_output/WIN/，传入 --release-only 时仅在 release/ 输出
 * 分发形态：解包目录压缩包——下载者解压即可看到完整文件结构（比自解压单 exe 更透明可信），
 * 当 exe 所在目录可写时，首次运行会在该目录创建 anime/、sound/、data/。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const arch = process.argv[2] || 'x64';
if (!['x64', 'arm64'].includes(arch)) throw new Error('仅支持 x64 或 arm64');
const pkg = require('../package.json');
const root = path.join(__dirname, '..');
const release = path.join(root, 'release');
// electron-builder 解包目录命名：默认架构 = win-unpacked（无后缀），其余 = win-<arch>-unpacked
const srcDir = path.join(release, arch === 'x64' ? 'win-unpacked' : `win-${arch}-unpacked`);
const folderName = ['DeepSeekPet', pkg.version, 'win', arch].join('-');
const zipName = `${folderName}.zip`;
const zipPath = path.join(release, zipName);

if (!fs.existsSync(srcDir)) {
  console.error(`[pack-win-zip] 找不到解包目录: ${srcDir}`);
  process.exit(1);
}

// 只清理本次创建的临时目录，保留用户可能已解压到 release/ 的便携版及其数据。
const tempDir = fs.mkdtempSync(path.join(release, '.win-zip-'));
try {
  const stageDir = path.join(tempDir, folderName);
  const stagedZip = path.join(tempDir, zipName);
  fs.cpSync(srcDir, stageDir, { recursive: true });
  execFileSync('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noqtn', '--keepParent', stageDir, stagedZip], { stdio: 'inherit' });
  fs.renameSync(stagedZip, zipPath);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
console.log(`[pack-win-zip] 已生成 ${zipName}`);

if (!process.argv.includes('--release-only')) {
  const outDir = path.join(root, '..', '..', 'pack_output', 'WIN');
  fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(zipPath, path.join(outDir, zipName));
  console.log(`[pack-win-zip] 已复制到 ${outDir}`);
}
