import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ENGINE_STOPPED,
  ENGINE_TIMEOUT,
  ENGINE_UNAVAILABLE,
  EngineClient,
  type SpawnFn,
} from '../../electron/main/engine';
import { resolveConfigPath, resolveEngineLaunch, type LaunchInput } from '../../electron/main/engine-launch';
import { LICENSE_METHODS, isLicenseMethod, sanitizeLicenseParams } from '../../electron/main/license-params';

// ---------------------------------------------------------------- parameter validation

describe('licence call validation (main process)', () => {
  it('accepts only the listed methods', () => {
    for (const m of LICENSE_METHODS) expect(isLicenseMethod(m)).toBe(true);
    for (const m of ['engine.hello', 'license.status ', 'export.run', '', 3, null, {}]) {
      expect(isLicenseMethod(m)).toBe(false);
    }
  });

  it('validates sign-in input and trims the email', () => {
    expect(sanitizeLicenseParams('license.signIn', { email: ' a@example.com ', password: 'pw' })).toEqual({
      email: 'a@example.com',
      password: 'pw',
    });
    for (const bad of [
      undefined,
      {},
      { email: 'a@example.com' },
      { email: 'a@example.com', password: '' },
      { email: 'a@example.com', password: 'x'.repeat(1025) },
      { email: 'x'.repeat(255), password: 'p' },
      { email: 5, password: 'p' },
      [],
      'text',
    ]) {
      expect(sanitizeLicenseParams('license.signIn', bad)).toBeNull();
    }
  });

  it('requires a UUID licence id and drops anything else', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    expect(sanitizeLicenseParams('license.activate', { license_id: id, label: 'x', extra: 1 })).toEqual({
      license_id: id,
    });
    for (const bad of ['', '../x', 'abc', 42, null]) {
      expect(sanitizeLicenseParams('license.activate', { license_id: bad })).toBeNull();
    }
  });

  it('passes only the node kind of a workflow (no project data leaves the UI)', () => {
    expect(
      sanitizeLicenseParams('license.checkWorkflow', {
        nodes: [{ kind: 'input', path: 'C:/customer/images' }, { kind: 'detect' }],
      }),
    ).toEqual({ nodes: [{ kind: 'input' }, { kind: 'detect' }] });
    for (const bad of [
      { nodes: 'x' },
      { nodes: [1] },
      { nodes: [{ kind: 5 }] },
      { nodes: [{ kind: 'k'.repeat(65) }] },
      { nodes: Array.from({ length: 1001 }, () => ({ kind: 'detect' })) },
    ]) {
      expect(sanitizeLicenseParams('license.checkWorkflow', bad)).toBeNull();
    }
  });

  it('sends no parameters for methods that take none', () => {
    expect(sanitizeLicenseParams('license.status', { anything: 1 })).toEqual({});
    expect(sanitizeLicenseParams('license.deactivate', undefined)).toEqual({});
    expect(sanitizeLicenseParams('license.refresh', 'x')).toBeNull();
  });

  it('passes only a boolean force flag for "Check License now"', () => {
    expect(sanitizeLicenseParams('license.refresh', {})).toEqual({});
    expect(sanitizeLicenseParams('license.refresh', { force: true })).toEqual({ force: true });
    expect(sanitizeLicenseParams('license.refresh', { force: false, extra: 1 })).toEqual({ force: false });
    expect(sanitizeLicenseParams('license.refresh', { force: 'yes' })).toBeNull();
  });
});

// ---------------------------------------------------------------- launch plan

function input(overrides: Partial<LaunchInput> = {}, files: string[] = []): LaunchInput {
  return {
    isPackaged: false,
    appPath: path.resolve('/w/03-VISION-FORGE/desktop'),
    resourcesPath: path.resolve('/app/resources'),
    platform: 'win32',
    env: {},
    exists: (f) => files.includes(f),
    ...overrides,
  };
}

describe('engine launch plan', () => {
  const desktop = path.resolve('/w/03-VISION-FORGE/desktop');
  const host = path.resolve('/w/03-VISION-FORGE/host');
  const venvPython = path.join(host, '.venv', 'Scripts', 'python.exe');
  const localCfg = path.join(desktop, 'config', 'forge.config.local.json');
  const prodCfg = path.join(desktop, 'config', 'forge.config.production.json');

  it('development: uses the host virtual environment and the local config when present', () => {
    const plan = resolveEngineLaunch(input({}, [venvPython, localCfg]), 'D:/data', '0.1.0');
    expect(plan).toEqual({
      command: venvPython,
      args: ['-m', 'bt_forge_host', '--config', localCfg, '--data-dir', 'D:/data', '--app-version', '0.1.0'],
      cwd: host,
      configPath: localCfg,
    });
  });

  it('development: passes the AI engine and its pinned weights list when they are there (B-14)', () => {
    const engine = path.resolve('/w/03-VISION-FORGE/engine');
    const aiPython = path.join(engine, '.venv', 'Scripts', 'python.exe');
    const manifest = path.join(engine, 'biotensor_engine', 'models', 'weights.json');
    const plan = resolveEngineLaunch(
      input({}, [venvPython, localCfg, aiPython, manifest]),
      'D:/data',
      '0.1.0',
    );
    expect(plan?.args.slice(-6)).toEqual([
      '--ai-python',
      aiPython,
      '--ai-dir',
      engine,
      '--weights-manifest',
      manifest,
    ]);
    const noList = resolveEngineLaunch(input({}, [venvPython, localCfg, aiPython]), 'D:/data', '0.1.0');
    expect(noList?.args).not.toContain('--weights-manifest');
  });

  it('development: falls back to uv run and the production config', () => {
    const plan = resolveEngineLaunch(input(), 'D:/data', '0.1.0');
    expect(plan?.command).toBe('uv');
    expect(plan?.args.slice(0, 3)).toEqual(['run', '--project', host]);
    expect(plan?.configPath).toBe(prodCfg);
  });

  it('development: BT_FORGE_CONFIG selects the environment config', () => {
    expect(resolveConfigPath(input({ env: { BT_FORGE_CONFIG: 'cfg/test.json' } }))).toBe(
      path.resolve('cfg/test.json'),
    );
  });

  it('installed build: ignores development overrides and needs the bundled engine', () => {
    const env = { BT_FORGE_CONFIG: '/evil.json', BT_FORGE_ENGINE_PYTHON: '/evil/python.exe' };
    expect(resolveEngineLaunch(input({ isPackaged: true, env }), 'D:/data', '1.0.0')).toBeNull();
    const res = path.resolve('/app/resources');
    const exe = path.join(res, 'python', 'python.exe');
    const plan = resolveEngineLaunch(
      input({ isPackaged: true, env: { ...env, LOCALAPPDATA: path.resolve('/local') } }, [exe]),
      'D:/data',
      '1.0.0',
    );
    expect(plan?.command).toBe(exe);
    expect(plan?.args.slice(0, 3)).toEqual(['-I', '-m', 'bt_forge_host']);
    const at = (flag: string) => plan?.args[plan.args.indexOf(flag) + 1];
    expect(at('--ai-home')).toBe(path.join(path.resolve('/local'), 'BIOTENSOR Vision Forge', 'ai-engine'));
    expect(at('--uv')).toBe(path.join(res, 'uv', 'uv.exe'));
    expect(at('--engine-wheels')).toBe(path.join(res, 'ai'));
    expect(at('--weights-manifest')).toBe(path.join(res, 'ai', 'weights.json'));
    expect(plan?.args).not.toContain('/evil/python.exe');
    // A relative LOCALAPPDATA is not trusted: the AI engine goes under the app's data folder instead.
    const rel = resolveEngineLaunch(
      input({ isPackaged: true, env: { LOCALAPPDATA: 'x' } }, [exe]),
      'D:/data',
      '1.0.0',
    );
    expect(rel?.args[rel.args.indexOf('--ai-home') + 1]).toBe(path.join('D:/data', 'ai-engine'));
    expect(plan?.configPath).toBe(path.join(path.resolve('/app/resources'), 'forge.config.json'));
    expect(plan?.args).not.toContain('/evil.json');
  });
});

// ---------------------------------------------------------------- engine client with a fake process

class FakeProc extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 1234;
  exitCode: number | null = null;
  received: { id: number; method: string; params: unknown }[] = [];
  constructor(private readonly answer: (msg: { id: number; method: string }) => unknown) {
    super();
    let buf = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl)) as { id: number; method: string; params: unknown };
        buf = buf.slice(nl + 1);
        this.received.push(msg);
        const reply = this.answer(msg);
        if (reply !== undefined) this.stdout.write(JSON.stringify(reply) + '\n');
      }
    });
    this.stdin.on('finish', () => {
      this.exit(0);
    });
  }
  exit(code: number): void {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit('exit', code);
  }
  kill(): boolean {
    this.exit(1);
    return true;
  }
}

const PLAN = { command: 'python', args: [], cwd: '.', configPath: 'c.json' };
const helloOk = (m: { id: number; method: string }) =>
  m.method === 'engine.hello' ? { jsonrpc: '2.0', id: m.id, result: { version: '0.1.0' } } : undefined;

function client(answer: (m: { id: number; method: string }) => unknown, procs: FakeProc[] = []) {
  const spawnFn = vi.fn(() => {
    const p = new FakeProc(answer);
    procs.push(p);
    return p as unknown as ChildProcessWithoutNullStreams;
  }) as unknown as SpawnFn;
  return { engine: new EngineClient(PLAN, spawnFn, () => undefined), spawnFn, procs };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('EngineClient', () => {
  it('starts the process, says hello, then calls the method', async () => {
    const { engine, procs } = client(
      (m) => helloOk(m) ?? { jsonrpc: '2.0', id: m.id, result: { state: 'active' } },
    );
    const r = await engine.call('license.status', {}, 1000);
    expect(r).toEqual({ ok: true, value: { state: 'active' } });
    expect(engine.state).toBe('ready');
    expect(procs[0]?.received.map((m) => m.method)).toEqual(['engine.hello', 'license.status']);
  });

  it('maps JSON-RPC errors to BT codes with workflow details', async () => {
    const { engine } = client(
      (m) =>
        helloOk(m) ?? {
          jsonrpc: '2.0',
          id: m.id,
          error: { code: -32000, message: 'limit', data: { code: 'BT-ENG-1003', used: 3, allowed: 2 } },
        },
    );
    expect(await engine.call('license.checkWorkflow', {}, 1000)).toEqual({
      ok: false,
      error: { code: 'BT-ENG-1003', message: 'limit', used: 3, allowed: 2 },
    });
  });

  it('times out a call that gets no answer', async () => {
    const { engine } = client((m) => helloOk(m));
    const r = await engine.call('license.refresh', {}, 30);
    expect(r).toMatchObject({ ok: false, error: { code: ENGINE_TIMEOUT } });
  });

  it('fails pending calls when the process stops, then restarts on the next call', async () => {
    const procs: FakeProc[] = [];
    const { engine, spawnFn } = client((m) => helloOk(m), procs);
    const pending = engine.call('license.signIn', { password: 'x' }, 5000);
    await vi.waitFor(() => {
      expect(procs[0]?.received.length).toBe(2);
    });
    procs[0]?.exit(1);
    expect(await pending).toMatchObject({ ok: false, error: { code: ENGINE_STOPPED } });
    expect(engine.state).toBe('stopped');
    void engine.call('license.status', {}, 30);
    await vi.waitFor(() => {
      expect(spawnFn).toHaveBeenCalledTimes(2);
    });
  });

  it('gives up after repeated crashes and reports the engine as unavailable', async () => {
    const procs: FakeProc[] = [];
    const { engine } = client(() => undefined, procs); // never answers hello
    for (let i = 0; i < 3; i++) {
      const r = engine.call('license.status', {}, 10);
      await vi.waitFor(() => {
        expect(procs.length).toBe(i + 1);
      });
      procs[i]?.exit(1);
      expect(await r).toMatchObject({ ok: false, error: { code: ENGINE_UNAVAILABLE } });
    }
    expect(await engine.call('license.status', {}, 10)).toMatchObject({
      error: { code: ENGINE_UNAVAILABLE },
    });
    expect(engine.state).toBe('failed');
    expect(procs.length).toBe(3);
  });

  it('reports unavailable when there is no engine to start (installed build without engine)', async () => {
    const engine = new EngineClient(null, vi.fn(), () => undefined);
    expect(engine.state).toBe('unavailable');
    expect(await engine.call('license.status', {}, 10)).toMatchObject({
      error: { code: ENGINE_UNAVAILABLE },
    });
  });

  it('survives a spawn failure (e.g. uv not installed)', async () => {
    const spawnFn = vi.fn(() => {
      throw new Error('spawn uv ENOENT');
    }) as unknown as SpawnFn;
    const engine = new EngineClient(PLAN, spawnFn, () => undefined);
    expect(await engine.call('license.status', {}, 10)).toMatchObject({
      error: { code: ENGINE_UNAVAILABLE },
    });
  });

  it('ignores non-JSON output and unknown ids', async () => {
    const procs: FakeProc[] = [];
    const { engine } = client((m) => {
      if (m.method === 'engine.hello') {
        procs[0]?.stdout.write('not json\n{"jsonrpc":"2.0","id":999,"result":1}\n');
        return { jsonrpc: '2.0', id: m.id, result: {} };
      }
      return { jsonrpc: '2.0', id: m.id, result: 'fine' };
    }, procs);
    expect(await engine.call('license.status', {}, 1000)).toEqual({ ok: true, value: 'fine' });
  });

  it('stop() closes stdin so the host can exit by itself', async () => {
    const procs: FakeProc[] = [];
    const { engine } = client((m) => helloOk(m) ?? { jsonrpc: '2.0', id: m.id, result: {} }, procs);
    await engine.call('license.status', {}, 1000);
    engine.stop();
    await vi.waitFor(() => {
      expect(procs[0]?.exitCode).toBe(0);
    });
  });
});
