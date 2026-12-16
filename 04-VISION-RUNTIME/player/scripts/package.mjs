// Windows installer for the Vision Runtime Player (BT-05): release/BIOTENSOR-Vision-Runtime-Setup-<version>.exe
//
//   npm run package
//
// Same approach as Vision Forge (03-VISION-FORGE/docs/BT-06.03-FORGE_INSTALLER.md). What goes in (resources/):
//   python/   a relocatable CPython 3.12 (python-build-standalone, via uv) with biotensor-runtime and its locked
//             dependencies (04-VISION-RUNTIME/runtime/uv.lock, extras: video + api; no dev tools). The CPU build of
//             ONNX Runtime ("onnxruntime") only: onnxruntime and onnxruntime-gpu share one module name, so the GPU
//             build is never in the same environment (it is the optional GPU pack, see biotensor_runtime/gpu_pack.py).
//   uv/       uv.exe, used only to download the optional GPU pack when the user asks for it
//   runtime.config.json   the production config (licence server URL and public key; no secrets)
// Requires uv and Node 22+ on the build computer. Windows x64 only in this round.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const player = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeDir = path.resolve(player, '..', 'runtime');
const workspace = path.resolve(player, '..', '..');
const stage = path.join(player, 'release', 'stage');
const PYTHON = '3.12';
if (process.platform !== 'win32') throw new Error('this round builds the Windows x64 installer only');

const run = (cmd, args, opts = {}) => {
  console.log(`> ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
};
const step = (s) => console.log(`\n=== ${s}`);

step('clean');
rmSync(path.join(player, 'release'), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

step('production config (licence server URL + public key only)');
const cfg = JSON.parse(readFileSync(path.join(player, 'config', 'runtime.config.production.json'), 'utf8'));
if (cfg.environment !== 'production' || !cfg.license?.base_url?.startsWith('https://'))
  throw new Error('production config is not a production HTTPS config');
if (!cfg.license.pinned_keys || Object.keys(cfg.license.pinned_keys).length === 0)
  throw new Error('production config has no pinned public key: Runtime Pro could not verify its lease');
if (/private|secret/i.test(JSON.stringify(cfg))) throw new Error('config must not carry secrets');
writeFileSync(path.join(stage, 'runtime.config.json'), JSON.stringify(cfg, null, 2) + '\n');

step('bundled Python');
run('uv', ['python', 'install', PYTHON]);
const found = run('uv', ['python', 'find', '--managed-python', PYTHON]).trim();
cpSync(realpathSync(path.dirname(found)), path.join(stage, 'python'), { recursive: true, dereference: true });
const py = path.join(stage, 'python', 'python.exe');
rmSync(path.join(stage, 'python', 'Lib', 'EXTERNALLY-MANAGED'), { force: true });
const prefix = run(py, ['-I', '-c', 'import sys; print(sys.prefix)']).trim();
if (realpathSync(prefix) !== realpathSync(path.join(stage, 'python')))
  throw new Error(`bundled Python is not self-contained: its home is ${prefix}`);

step('runtime + locked dependencies (CPU ONNX Runtime)');
const req = path.join(player, 'release', 'runtime-requirements.txt');
run(
  'uv',
  [
    'export',
    '--frozen',
    '--no-dev',
    '--no-emit-project',
    '--no-hashes',
    '--extra',
    'video',
    '--extra',
    'api',
    '-o',
    req,
  ],
  { cwd: runtimeDir },
);
// local path packages (07-SHARED btpkg, 02-LICENSE-MANAGER client) are exported as editable paths: install them
// as normal wheels from the same folders instead, so nothing in the bundle points back to the build computer
const lines = readFileSync(req, 'utf8')
  .split(/\r?\n/)
  .filter((l) => l.trim() && !l.trim().startsWith('#') && !l.trim().startsWith('-e '));
if (lines.some((l) => /^onnxruntime-gpu/i.test(l)))
  throw new Error('the GPU build must not be in the installer');
writeFileSync(req, lines.join('\n') + '\n');
run('uv', ['pip', 'install', '--no-config', '--python', py, '-r', req]);
for (const local of [
  path.join(workspace, '07-SHARED', 'shared-sdk', 'btpkg'),
  path.join(workspace, '02-LICENSE-MANAGER', 'client-sdk'),
  runtimeDir,
])
  run('uv', ['pip', 'install', '--no-config', '--no-deps', '--python', py, local]);
const check = run(py, [
  '-I',
  '-c',
  'import json, importlib.util as u, onnxruntime as o, biotensor_runtime.player_host, biotensor_package, bt_license_client, cv2; ' +
    'print(json.dumps({"ort": o.__version__, "providers": o.get_available_providers(), "gpu_pkg": u.find_spec("onnxruntime_gpu") is not None}))',
]).trim();
console.log(check);
const info = JSON.parse(check.split(/\r?\n/).pop());
if (info.providers.includes('CUDAExecutionProvider'))
  throw new Error('bundle has the GPU build of ONNX Runtime');
writeFileSync(path.join(player, 'release', 'bundle-info.json'), JSON.stringify(info, null, 2) + '\n');

step('uv (GPU pack download only)');
const uvExe = run('where', ['uv']).split(/\r?\n/)[0].trim();
mkdirSync(path.join(stage, 'uv'));
cpSync(uvExe, path.join(stage, 'uv', 'uv.exe'));

step('desktop app');
run('npm', ['run', 'build'], { cwd: player, shell: true });
if (!existsSync(path.join(player, 'dist', 'renderer', 'index.html')))
  throw new Error('renderer build missing');

step('installer');
run('npx', ['electron-builder', '--win', 'nsis', '--x64', '--config', 'electron-builder.config.cjs'], {
  cwd: player,
  shell: true,
  stdio: 'inherit',
});
console.log('\ndone: see release/');
