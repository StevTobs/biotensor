import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { HOST_STOPPED, HOST_TIMEOUT, HOST_UNAVAILABLE, HostClient } from '../../electron/main/host';
import { dataDir, resolveConfig, resolveHostLaunch, type LaunchInput } from '../../electron/main/launch';
import { isDirectMethod, sanitizeAction, sanitizeDirect } from '../../electron/main/params';
import {
  CONTENT_SECURITY_POLICY,
  isAllowedExternalUrl,
  isTrustedRendererUrl,
  resolveAppRequest,
} from '../../electron/main/policy';

const base = (over: Partial<LaunchInput> = {}): LaunchInput => ({
  isPackaged: true,
  appPath: path.join('C:', 'app', 'resources', 'app.asar'),
  resourcesPath: path.join('C:', 'app', 'resources'),
  platform: 'win32',
  env: { LOCALAPPDATA: path.join('C:', 'Users', 'u', 'AppData', 'Local') },
  homedir: path.join('C:', 'Users', 'u'),
  exists: () => true,
  ...over,
});

describe('launch', () => {
  it('installed build runs the bundled Python in isolated mode with the bundled config', () => {
    const plan = resolveHostLaunch(base())!;
    expect(plan.command).toBe(path.join('C:', 'app', 'resources', 'python', 'python.exe'));
    expect(plan.args.slice(0, 3)).toEqual(['-I', '-m', 'biotensor_runtime.player_host']);
    expect(plan.args).toContain(path.join('C:', 'app', 'resources', 'runtime.config.json'));
    expect(plan.args).toContain('--uv');
    const data = path.join('C:', 'Users', 'u', 'AppData', 'Local', 'BIOTENSOR', 'VisionRuntime');
    expect(plan.args[plan.args.indexOf('--data-dir') + 1]).toBe(data);
    expect(plan.args[plan.args.indexOf('--gpu-home') + 1]).toBe(data);
  });

  it('installed build ignores development overrides and reports a broken bundle', () => {
    const env = { BT_RUNTIME_PYTHON: 'evil.exe', BT_RUNTIME_CONFIG: 'evil.json', LOCALAPPDATA: 'C:\\x' };
    expect(resolveHostLaunch(base({ env }))!.command).not.toBe('evil.exe');
    expect(resolveConfig(base({ env }))).not.toContain('evil');
    expect(resolveHostLaunch(base({ exists: () => false }))).toBeNull();
    expect(resolveHostLaunch(base({ exists: (f) => !f.includes('uv') }))!.args).not.toContain('--uv');
  });

  it('development uses the runtime venv and the local config when present', () => {
    const dev = base({ isPackaged: false, appPath: path.join('C:', 'repo', '04-VISION-RUNTIME', 'player') });
    const plan = resolveHostLaunch(dev)!;
    expect(plan.command).toBe(
      path.join('C:', 'repo', '04-VISION-RUNTIME', 'runtime', '.venv', 'Scripts', 'python.exe'),
    );
    expect(resolveConfig(dev)).toContain('runtime.config.local.json');
    expect(resolveConfig({ ...dev, exists: () => false })).toContain('runtime.config.production.json');
  });

  it('data folder without LOCALAPPDATA', () => {
    expect(dataDir({ env: {}, homedir: '/home/u' })).toBe(
      path.join('/home/u', '.local', 'share', 'BIOTENSOR', 'VisionRuntime'),
    );
  });
});

describe('params', () => {
  it('only listed methods, only the needed parameters', () => {
    expect(isDirectMethod('hello')).toBe(true);
    expect(isDirectMethod('model.open')).toBe(false); // needs a dialog
    expect(isDirectMethod('session.export')).toBe(false);
    expect(sanitizeDirect('license.sign_in', { email: 'a@b.c', password: 'x', path: 'C:\\' })).toEqual({
      email: 'a@b.c',
      password: 'x',
    });
    expect(sanitizeDirect('license.sign_in', { email: 'a@b.c' })).toBeNull();
    expect(sanitizeDirect('license.activate', { license_id: 'L'.repeat(101) })).toBeNull();
    expect(sanitizeDirect('hello', { anything: 1 })).toEqual({});
  });

  it('actions are checked and never carry paths', () => {
    expect(sanitizeAction({ type: 'openModel', device: 'gpu', path: 'C:\\x.btpkg' })).toEqual({
      type: 'openModel',
      device: 'gpu',
    });
    expect(sanitizeAction({ type: 'openModel', device: 'tpu' })).toBeNull();
    expect(sanitizeAction({ type: 'startWebcam', index: 16, every: 1 })).toBeNull();
    expect(sanitizeAction({ type: 'startWebcam', index: 1, every: 0 })).toBeNull();
    expect(sanitizeAction({ type: 'startRtsp', url: 'file:///C:/Windows/win.ini', every: 1 })).toBeNull();
    expect(sanitizeAction({ type: 'startRtsp', url: ' rtsp://u:p@cam/1 ', every: 2 })).toEqual({
      type: 'startRtsp',
      url: 'rtsp://u:p@cam/1',
      every: 2,
    });
    expect(sanitizeAction({ type: 'exportResults', format: 'xml', threshold: 0.5 })).toBeNull();
    expect(sanitizeAction({ type: 'exportResults', format: 'csv', threshold: 2 })).toBeNull();
    expect(sanitizeAction({ type: 'saveImage', threshold: 0.3 })).toEqual({
      type: 'saveImage',
      threshold: 0.3,
    });
    expect(sanitizeAction({ type: 'shell', cmd: 'calc' })).toBeNull();
    expect(sanitizeAction(null)).toBeNull();
  });
});

describe('policy', () => {
  it('serves only files inside the renderer folder', () => {
    const root = path.resolve('dist', 'renderer');
    expect(resolveAppRequest('app://runtime/index.html', root)).toBe(path.join(root, 'index.html'));
    expect(resolveAppRequest('app://runtime/../../secret.txt', root)).toBe(path.join(root, 'secret.txt'));
    expect(resolveAppRequest('app://runtime/%2e%2e%5csecret', root)).toBeNull();
    expect(resolveAppRequest('app://forge/index.html', root)).toBeNull();
  });

  it('trusts only its own page, opens only biotensor.tech outside', () => {
    expect(isTrustedRendererUrl('app://runtime/index.html', undefined)).toBe(true);
    expect(isTrustedRendererUrl('https://evil.example/', undefined)).toBe(false);
    expect(isAllowedExternalUrl('https://www.biotensor.tech/download')).toBe(true);
    expect(isAllowedExternalUrl('http://www.biotensor.tech/')).toBe(false);
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe');
  });
});

// ---------------------------------------------------------------- host process

class FakeProc extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  written: string[] = [];
  constructor() {
    super();
    this.stdin.on('data', (b: Buffer) => this.written.push(...b.toString().split('\n').filter(Boolean)));
  }
  kill(): boolean {
    this.killed = true;
    this.emit('exit', null);
    return true;
  }
  say(obj: unknown): void {
    this.stdout.write(JSON.stringify(obj) + '\n');
  }
}

function setup(): { client: HostClient; procs: FakeProc[]; events: [string, unknown][]; logs: string[] } {
  const procs: FakeProc[] = [];
  const events: [string, unknown][] = [];
  const logs: string[] = [];
  const spawnFn = vi.fn(() => {
    const p = new FakeProc();
    procs.push(p);
    setTimeout(() => p.say({ jsonrpc: '2.0', method: 'ready', params: {} }), 1);
    return p as unknown as ChildProcessWithoutNullStreams;
  });
  const client = new HostClient(
    { command: 'py', args: [], cwd: '.' },
    spawnFn,
    (_l, e, extra) => logs.push(e + JSON.stringify(extra ?? {})),
    (m, p) => events.push([m, p]),
  );
  return { client, procs, events, logs };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe('host client', () => {
  it('sends a request and passes the answer back; notifications go to onEvent', async () => {
    const { client, procs, events } = setup();
    const pending = client.call<{ v: number }>('hello', { a: 1 }, 1000);
    await tick();
    const p = procs[0]!;
    const req = JSON.parse(p.written[0]!) as { id: number; method: string };
    expect(req.method).toBe('hello');
    p.say({ jsonrpc: '2.0', method: 'stream.frame', params: { count: 1 } });
    p.say({ jsonrpc: '2.0', id: req.id, result: { v: 2 } });
    expect(await pending).toEqual({ ok: true, value: { v: 2 } });
    expect(events).toContainEqual(['stream.frame', { count: 1 }]);
    expect(events).toContainEqual(['host.state', { state: 'ready' }]);
  });

  it('maps host errors, times out, and fails pending calls when the process stops', async () => {
    const { client, procs } = setup();
    const a = client.call('model.open', {}, 1000);
    await tick();
    const p = procs[0]!;
    const id = (JSON.parse(p.written[0]!) as { id: number }).id;
    p.say({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: 'x', data: { code: 'BT-RUN-0201', message: 'broken' } },
    });
    expect(await a).toEqual({ ok: false, error: { code: 'BT-RUN-0201', message: 'broken' } });
    expect(await client.call('hello', {}, 10)).toMatchObject({ ok: false, error: { code: HOST_TIMEOUT } });
    const c = client.call('hello', {}, 1000);
    await tick();
    p.emit('exit', 1);
    expect(await c).toMatchObject({ ok: false, error: { code: HOST_STOPPED } });
  });

  it('restarts after a crash, but not more than 3 times a minute', async () => {
    const { client, procs } = setup();
    for (let i = 0; i < 3; i++) {
      const c = client.call('hello', {}, 1000);
      await tick();
      procs[i]!.emit('exit', 1);
      await c;
    }
    expect(await client.call('hello', {}, 1000)).toMatchObject({
      ok: false,
      error: { code: HOST_UNAVAILABLE },
    });
    expect(client.state).toBe('failed');
    expect(procs).toHaveLength(3);
    const again = client.restart(); // a deliberate restart (GPU pack) is allowed
    expect(await again).toBe(true);
    expect(procs).toHaveLength(4);
  });

  it('no launch plan = unavailable; parameters never logged', async () => {
    const c = new HostClient(null, vi.fn(), vi.fn(), vi.fn());
    expect(await c.call('hello', {}, 100)).toMatchObject({ ok: false, error: { code: HOST_UNAVAILABLE } });
    const { client, procs, logs } = setup();
    const r = client.call('license.sign_in', { email: 'a@b.c', password: 'Sup3rSecret' }, 10);
    await r;
    procs[0]!.stderr.write('{"event":"x"}\n');
    await tick();
    expect(logs.join('\n')).not.toContain('Sup3rSecret');
  });
});

describe('preload', () => {
  it('requires nothing but electron at runtime (a sandboxed preload cannot load other modules)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload', 'preload.ts'), 'utf8');
    const runtimeImports = [...src.matchAll(/^import (?!type )[^;]*from '([^']+)'/gm)].map((m) => m[1]);
    expect(runtimeImports).toEqual(['electron']);
  });
});
