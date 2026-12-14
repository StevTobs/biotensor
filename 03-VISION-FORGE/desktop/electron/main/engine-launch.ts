/**
 * How the desktop app starts the engine host (03-VISION-FORGE/host) and which environment config it uses.
 * Pure function so it can be unit-tested; main.ts passes the real paths.
 *
 * Development: the host's virtual environment (`uv sync` in 03-VISION-FORGE/host), or `uv run` as fallback.
 * Config: BT_FORGE_CONFIG, else config/forge.config.local.json (git-ignored, your local server), else
 * config/forge.config.production.json (committed; no pinned key until the server's key exists).
 * Installed build: a bundled engine and config under resources/ (BT-04.01.18 Installer); until that exists
 * the app reports the engine as not available instead of guessing.
 */
import * as path from 'node:path';

export interface LaunchInput {
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  exists: (file: string) => boolean;
}

export interface LaunchPlan {
  command: string;
  args: string[];
  cwd: string;
  configPath: string;
}

export function resolveConfigPath(input: LaunchInput): string {
  if (input.isPackaged) return path.join(input.resourcesPath, 'forge.config.json');
  const fromEnv = input.env['BT_FORGE_CONFIG'];
  if (fromEnv) return path.resolve(fromEnv);
  const local = path.join(input.appPath, 'config', 'forge.config.local.json');
  if (input.exists(local)) return local;
  return path.join(input.appPath, 'config', 'forge.config.production.json');
}

export function resolveEngineLaunch(
  input: LaunchInput,
  dataDir: string,
  appVersion: string,
): LaunchPlan | null {
  const configPath = resolveConfigPath(input);
  const hostArgs = ['--config', configPath, '--data-dir', dataDir, '--app-version', appVersion];
  if (input.isPackaged) {
    const exe = path.join(
      input.resourcesPath,
      'engine',
      input.platform === 'win32' ? 'bt-forge-host.exe' : 'bt-forge-host',
    );
    if (!input.exists(exe)) return null;
    return { command: exe, args: hostArgs, cwd: path.dirname(exe), configPath };
  }
  const hostDir = path.resolve(input.appPath, '..', 'host');
  const venvPython =
    input.platform === 'win32'
      ? path.join(hostDir, '.venv', 'Scripts', 'python.exe')
      : path.join(hostDir, '.venv', 'bin', 'python');
  const python = input.env['BT_FORGE_ENGINE_PYTHON'] ?? venvPython;
  // AI engine (PyTorch) for training / export: 03-VISION-FORGE/engine/.venv, or BT_FORGE_AI_PYTHON.
  const aiDir = path.resolve(input.appPath, '..', 'engine');
  const aiPython =
    input.env['BT_FORGE_AI_PYTHON'] ??
    (input.platform === 'win32'
      ? path.join(aiDir, '.venv', 'Scripts', 'python.exe')
      : path.join(aiDir, '.venv', 'bin', 'python'));
  const aiArgs = input.exists(aiPython) ? ['--ai-python', aiPython, '--ai-dir', aiDir] : [];
  if (input.exists(python)) {
    return {
      command: python,
      args: ['-m', 'bt_forge_host', ...hostArgs, ...aiArgs],
      cwd: hostDir,
      configPath,
    };
  }
  return {
    command: 'uv',
    args: ['run', '--project', hostDir, 'python', '-m', 'bt_forge_host', ...hostArgs, ...aiArgs],
    cwd: hostDir,
    configPath,
  };
}
