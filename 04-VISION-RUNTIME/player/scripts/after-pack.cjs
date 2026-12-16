// BT-06.02.21 Safe update: list every file this version installs in resources/install-files.txt.
// The next version's installer keeps the old files during an update and afterwards removes only the
// ones in this list that it no longer ships (scripts/prune-install.py). Windows builds only.
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = path.join('resources', 'install-files.txt');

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
  if (context.electronPlatformName !== 'win32') return;
  const root = context.appOutDir;
  const files = listFiles(root).filter((f) => f !== MANIFEST.split(path.sep).join('/'));
  files.push(MANIFEST.split(path.sep).join('/'));
  files.sort();
  fs.writeFileSync(path.join(root, MANIFEST), files.join('\n') + '\n', 'utf8');
  console.log(`  • install manifest  files=${files.length}`);
};
