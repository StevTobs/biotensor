// BT-06.03.16 macOS Preview: ad-hoc sign the packed app before it goes into the dmg.
// Apple silicon will not run code without a signature, and electron-builder skips signing when there is no
// Developer ID (identity: null). An ad-hoc signature ("-") keeps the bundle valid; it does not identify
// BIOTENSOR, so Gatekeeper still asks the user to allow the app once. Windows builds are not touched.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
};
