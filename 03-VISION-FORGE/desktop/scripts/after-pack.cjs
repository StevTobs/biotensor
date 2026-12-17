// BT-06.03.16 macOS Preview: ad-hoc sign the packed app before it goes into the dmg.
// Apple silicon will not run code without a signature, and electron-builder skips signing when there is no
// Developer ID (identity: null). An ad-hoc signature ("-") keeps the bundle valid; it does not identify
// BIOTENSOR, so Gatekeeper still asks the user to allow the app once.
// BT-06.02.21 Safe update (Windows): list every installed file in resources/install-files.txt. The next
// version's installer keeps the old files during an update and afterwards removes only the ones in this list
// that it no longer ships (scripts/prune-install.py).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = 'resources/install-files.txt';

function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out;
}

exports.listFiles = listFiles;

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'win32') {
    const files = listFiles(context.appOutDir).filter((f) => f !== MANIFEST);
    files.push(MANIFEST);
    files.sort();
    fs.writeFileSync(path.join(context.appOutDir, MANIFEST), files.join('\n') + '\n', 'utf8');
    console.log(`  • install manifest  files=${files.length}`);
    return;
  }
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
};
