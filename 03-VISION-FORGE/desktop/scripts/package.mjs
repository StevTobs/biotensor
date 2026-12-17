// BT-06.03.01 Windows Installer: builds release/BIOTENSOR-Vision-Forge-Setup-<version>.exe
// BT-06.03.16 macOS Preview: on a Mac (Apple silicon) the same script builds
//   release/BIOTENSOR-Vision-Forge-<version>-mac-arm64-preview.dmg (ad-hoc signed, not notarized).
//
//   npm run package
//
// What goes in (resources/):
//   python/   a relocatable CPython 3.12 (python-build-standalone, via uv) with the engine host and its locked
//             runtime dependencies installed (host/uv.lock, no dev tools)
//   uv/       uv.exe, used only to install the AI engine on demand (BT-06.03.03)
//   ai/       the BIOTENSOR AI engine wheel, the pinned pretrained-weights list (weights.json) and the
//             locked AI package lists with hashes (requirements-<variant>.txt)
//   forge.config.json   the production config (License Server URL and public signing key; no secrets)
// PyTorch itself is NOT bundled: it is downloaded from the official PyTorch index when the user installs the
// AI engine from the Home page. That keeps the installer small enough to download.
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forge = path.resolve(desktop, '..');
const hostDir = path.join(forge, 'host');
const engineDir = path.join(forge, 'engine');
const stage = path.join(desktop, 'release', 'stage');
const PYTHON = '3.12';
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
if (!WIN && !MAC) throw new Error('installers are built on Windows (exe) or macOS (dmg) only');

const run = (cmd, args, opts = {}) => {
  console.log(`> ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
};
const step = (s) => console.log(`\n=== ${s}`);

step('clean');
rmSync(path.join(desktop, 'release'), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

step('production config (must have a pinned public key)');
const cfgPath = path.join(desktop, 'config', 'forge.config.production.json');
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
if (cfg.environment !== 'production' || !cfg.license?.base_url?.startsWith('https://'))
  throw new Error('production config is not a production HTTPS config');
if (!cfg.license.pinned_keys || Object.keys(cfg.license.pinned_keys).length === 0)
  throw new Error('production config has no pinned public key: a release build cannot verify licences');
if (/private|secret/i.test(JSON.stringify(cfg))) throw new Error('config must not carry secrets');
// BT-06.03.11: an installed copy can only update itself if it trusts the update signing key.
// The macOS preview does not update itself (updates are Windows installers), so it needs no update key.
if (
  WIN &&
  (!cfg.update?.manifest_url?.startsWith('https://') ||
    Object.keys(cfg.update.pinned_keys ?? {}).length === 0)
) {
  if (process.env.BT_FORGE_ALLOW_NO_UPDATE_KEY !== '1')
    throw new Error(
      'production config has no update signing key: run `node scripts/update-sign.mjs keygen --out <folder outside the repo>` ' +
        'and add the printed public key to update.pinned_keys (set BT_FORGE_ALLOW_NO_UPDATE_KEY=1 only for a test build)',
    );
  console.warn('WARNING: building without an update key: this installer will never update itself');
}
writeFileSync(path.join(stage, 'forge.config.json'), JSON.stringify(cfg, null, 2) + '\n');

step('bundled Python');
run('uv', ['python', 'install', PYTHON]);
const found = run('uv', ['python', 'find', '--managed-python', PYTHON]).trim();
// Windows: <home>/python.exe; macOS: <home>/bin/python3.12
const pyHome = realpathSync(WIN ? path.dirname(found) : path.dirname(path.dirname(found)));
if (WIN) cpSync(pyHome, path.join(stage, 'python'), { recursive: true, dereference: true });
// macOS: bin/python3 is a symlink, and Node's cpSync keeps nested symlinks pointing at uv's copy. cp -RL copies
// real files, so the bundled Python finds its home inside the app.
else run('cp', ['-RL', pyHome, path.join(stage, 'python')]);
const py = path.join(stage, 'python', WIN ? 'python.exe' : path.join('bin', 'python3'));
// python-build-standalone marks itself as externally managed; this copy is ours alone.
rmSync(path.join(stage, 'python', ...(WIN ? ['Lib'] : ['lib', `python${PYTHON}`]), 'EXTERNALLY-MANAGED'), {
  force: true,
});
const prefix = run(py, ['-I', '-c', 'import sys; print(sys.prefix)']).trim();
if (realpathSync(prefix) !== realpathSync(path.join(stage, 'python')))
  throw new Error(`bundled Python is not self-contained: its home is ${prefix}`);

step('engine host + locked runtime dependencies');
const req = path.join(desktop, 'release', 'host-requirements.txt');
run('uv', ['export', '--frozen', '--no-dev', '--no-emit-project', '--no-hashes', '-o', req], {
  cwd: hostDir,
});
// --refresh: the host and bt-license-client are local folders whose version number rarely changes, and uv
// otherwise reuses a wheel it built earlier from older sources (a release once shipped a License client
// without check_now, so "ตรวจ License ทันที" crashed).
run('uv', ['pip', 'install', '--no-config', '--refresh', '--python', py, '-r', req], { cwd: hostDir });
run('uv', ['pip', 'install', '--no-config', '--refresh', '--no-deps', '--python', py, hostDir]);
run(py, ['-I', '-c', 'import bt_forge_host.__main__, bt_license_client, PIL; print("host ok")']);

step('bundled sources match the repository');
const SAME_AS_SOURCE = {
  bt_forge_host: path.join(hostDir, 'src', 'bt_forge_host'),
  bt_license_client: path.join(forge, '..', '02-LICENSE-MANAGER', 'client-sdk', 'src', 'bt_license_client'),
};
const sitePackages = run(py, [
  '-I',
  '-c',
  'import sysconfig; print(sysconfig.get_paths()["purelib"])',
]).trim();
for (const [pkg, src] of Object.entries(SAME_AS_SOURCE)) {
  const files = readdirSync(src, { recursive: true }).filter((f) => String(f).endsWith('.py'));
  const stale = files.filter((f) => {
    const bundled = path.join(sitePackages, pkg, String(f));
    return !existsSync(bundled) || !readFileSync(bundled).equals(readFileSync(path.join(src, String(f))));
  });
  if (stale.length) throw new Error(`bundled ${pkg} differs from the repository: ${stale.join(', ')}`);
  console.log(`${pkg}: ${String(files.length)} files match`);
}

step('uv (AI engine installer)');
const uvExe = run(WIN ? 'where' : 'which', ['uv'])
  .split(/\r?\n/)[0]
  .trim();
mkdirSync(path.join(stage, 'uv'));
cpSync(uvExe, path.join(stage, 'uv', WIN ? 'uv.exe' : 'uv'));

step('AI engine wheel + weights list');
mkdirSync(path.join(stage, 'ai'));
run('uv', ['build', '--wheel', '--no-config', '--out-dir', path.join(stage, 'ai'), engineDir]);
// the engine's model-package library (07-SHARED, not on PyPI) is installed from the same folder
run('uv', [
  'build',
  '--wheel',
  '--no-config',
  '--out-dir',
  path.join(stage, 'ai'),
  path.join(forge, '..', '07-SHARED', 'shared-sdk', 'btpkg'),
]);
cpSync(
  path.join(engineDir, 'biotensor_engine', 'models', 'weights.json'),
  path.join(stage, 'ai', 'weights.json'),
);
// BT-06.02.33 F-3: the packages the app installs on demand, pinned with SHA-256 (scripts/lock_ai_requirements.py)
for (const variant of WIN ? ['cuda', 'cpu'] : ['cpu']) {
  const list = path.join(
    desktop,
    'config',
    'ai-requirements',
    `${WIN ? 'windows-x64' : 'macos-arm64'}-${variant}.txt`,
  );
  if (!existsSync(list) || !readFileSync(list, 'utf8').includes('--hash=sha256:'))
    throw new Error(`locked AI package list missing: ${list}`);
  cpSync(list, path.join(stage, 'ai', `requirements-${variant}.txt`));
}

step('desktop app');
run('npm', ['run', 'build'], { cwd: desktop, shell: true });
if (!existsSync(path.join(desktop, 'dist', 'renderer', 'index.html')))
  throw new Error('renderer build missing');

step('installer');
const target = WIN ? ['--win', 'nsis', '--x64'] : ['--mac', 'dmg', '--arm64'];
run('npx', ['electron-builder', ...target, '--config', 'electron-builder.config.cjs'], {
  cwd: desktop,
  shell: true,
  stdio: 'inherit',
});
console.log('\ndone: see release/');
