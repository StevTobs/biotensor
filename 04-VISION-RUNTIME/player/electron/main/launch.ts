/**
 * How the Player starts its Python host (biotensor_runtime.player_host). Pure function, unit tested.
 *
 * Installed build: resources/python (bundled CPython with the Runtime and its locked dependencies),
 * resources/uv (only for the optional GPU pack), resources/runtime.config.json (licence server URL and public key).
 * Data (licence, GPU pack): %LOCALAPPDATA%\BIOTENSOR\VisionRuntime, the same folder the command line uses, so
 * a Runtime Pro activation made in either one is seen by both.
 * Development: 04-VISION-RUNTIME/runtime/.venv (uv sync), config from BT_RUNTIME_CONFIG, config/runtime.config.local.json
 * or the production config. Development overrides are ignored in an installed build.
 */
import * as path from 'node:path';

export interface LaunchInput {
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  homedir: string;
  exists: (file: string) => boolean;
}

export interface LaunchPlan {
  command: string;
  args: string[];
  cwd: string;
}

export function dataDir(input: Pick<LaunchInput, 'env' | 'homedir'>): string {
  const local = input.env['LOCALAPPDATA'];
  const base = local && path.isAbsolute(local) ? local : path.join(input.homedir, '.local', 'share');
  return path.join(base, 'BIOTENSOR', 'VisionRuntime');
}

export function resolveConfig(input: LaunchInput): string {
  if (input.isPackaged) return path.join(input.resourcesPath, 'runtime.config.json');
  const fromEnv = input.env['BT_RUNTIME_CONFIG'];
  if (fromEnv) return path.resolve(fromEnv);
  const local = path.join(input.appPath, 'config', 'runtime.config.local.json');
  return input.exists(local) ? local : path.join(input.appPath, 'config', 'runtime.config.production.json');
}

export function resolveHostLaunch(input: LaunchInput): LaunchPlan | null {
  const data = dataDir(input);
  const common = ['--config', resolveConfig(input), '--data-dir', data, '--gpu-home', data];
  const win = input.platform === 'win32';
  if (input.isPackaged) {
    const res = input.resourcesPath;
    const exe = path.join(res, 'python', win ? 'python.exe' : path.join('bin', 'python3'));
    if (!input.exists(exe)) return null;
    const uv = path.join(res, 'uv', win ? 'uv.exe' : 'uv');
    return {
      command: exe,
      // -I: isolated, so PYTHON* variables and the user's site-packages cannot change what runs
      args: [
        '-I',
        '-m',
        'biotensor_runtime.player_host',
        ...common,
        ...(input.exists(uv) ? ['--uv', uv] : []),
      ],
      cwd: res,
    };
  }
  const runtimeDir = path.resolve(input.appPath, '..', 'runtime');
  const py =
    input.env['BT_RUNTIME_PYTHON'] ??
    path.join(runtimeDir, '.venv', win ? path.join('Scripts', 'python.exe') : path.join('bin', 'python'));
  if (!input.exists(py)) return null;
  return { command: py, args: ['-m', 'biotensor_runtime.player_host', ...common], cwd: runtimeDir };
}
