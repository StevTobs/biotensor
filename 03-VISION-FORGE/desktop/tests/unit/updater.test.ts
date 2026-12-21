/**
 * BT-06.03.10–12: update check, signature verification, download integrity, install hand-off and rollback.
 * A local HTTP server plays GitHub Releases; keys are made for the test only (never a real release key).
 */
// @vitest-environment node
import { createServer, type Server } from 'node:http';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildManifest, canonicalJson as scriptCanonical, keygen } from '../../scripts/update-sign.mjs';
import {
  INSTALLER_ARGS,
  UPDATE_ERROR,
  UpdateError,
  Updater,
  canonicalJson,
  compareVersions,
  downloadInstaller,
  isAllowedUpdateUrl,
  parseUpdateConfig,
  verifyManifest,
  type FetchFn,
  type UpdateConfig,
} from '../../electron/main/updater';
import { CloseGuard } from '../../electron/main/close-guard';

const work = mkdtempSync(path.join(tmpdir(), 'bt-update-'));
const keys = path.join(work, 'keys');
let server: Server;
let base = '';
const files = new Map<string, Buffer>();
let requests: string[] = [];

/** Plays a TLS front end: the signed https URLs reach the plain-http test server unchanged. */
const fetchFn: FetchFn = async (url, init) => {
  const res = await fetch(url.replace('https://127.0.0.1', 'http://127.0.0.1'), init);
  return { ok: res.ok, status: res.status, url, body: res.body, headers: res.headers };
};

function installer(version: string, size = 4096): string {
  const file = path.join(work, `BIOTENSOR-Vision-Forge-Setup-${version}.exe`);
  writeFileSync(file, Buffer.alloc(size, version));
  files.set(`/dl/${path.basename(file)}`, readFileSync(file));
  return file;
}

let key: { keyId: string; publicKey: string; file: string };
let config: UpdateConfig;

async function publish(
  version: string,
  previous: unknown = null,
  keyFile = key.file,
): Promise<Record<string, unknown>> {
  const exe = installer(version);
  const m = await buildManifest({
    keyFile,
    keyId: path.basename(keyFile).replace('.private.pem', ''),
    installer: exe,
    url: `${base.replace('http:', 'https:')}/dl/${path.basename(exe)}`,
    version,
    notesTh: `รุ่น ${version} (ข้อมูลทดสอบ)`,
    notesEn: `Version ${version} (test data)`,
    previous,
  });
  return m;
}

function serve(manifest: unknown): void {
  files.set('/forge-update.json', Buffer.from(JSON.stringify(manifest)));
}

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.url ?? '');
    const body = files.get(req.url ?? '');
    if (!body) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Length', body.length);
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  key = keygen(keys);
  config = {
    manifestUrl: `${base.replace('http:', 'https:')}/forge-update.json`,
    pinnedKeys: { [key.keyId]: key.publicKey },
  };
});

afterAll(() => {
  server.close();
  rmSync(work, { recursive: true, force: true });
});

beforeEach(() => {
  requests = [];
});

const asServed = (m: unknown): string => JSON.stringify(m);

describe('config', () => {
  it('needs an https manifest URL and at least one Ed25519 key', () => {
    const k = { 'update-1': key.publicKey };
    expect(
      parseUpdateConfig({ update: { manifest_url: 'https://github.com/x/y.json', pinned_keys: k } }, false),
    ).toEqual({ manifestUrl: 'https://github.com/x/y.json', pinnedKeys: k });
    expect(parseUpdateConfig({}, false)).toBeNull();
    expect(parseUpdateConfig({ update: { manifest_url: 'https://a/b', pinned_keys: {} } }, false)).toBeNull();
    expect(
      parseUpdateConfig({ update: { manifest_url: 'http://github.com/x', pinned_keys: k } }, false),
    ).toBeNull();
    expect(
      parseUpdateConfig({ update: { manifest_url: 'https://a/b', pinned_keys: { x: 'short' } } }, false),
    ).toBeNull();
    expect(
      parseUpdateConfig({ update: { manifest_url: 'http://127.0.0.1:1/m', pinned_keys: k } }, false),
    ).toBeNull();
    expect(
      parseUpdateConfig({ update: { manifest_url: 'http://127.0.0.1:1/m', pinned_keys: k } }, true),
    ).not.toBeNull();
  });

  it('allows https, and plain http only to this computer in tests', () => {
    expect(isAllowedUpdateUrl('https://github.com/a', false)).toBe(true);
    expect(isAllowedUpdateUrl('https://user:pw@github.com/a', false)).toBe(false);
    expect(isAllowedUpdateUrl('http://127.0.0.1/a', false)).toBe(false);
    expect(isAllowedUpdateUrl('http://127.0.0.1/a', true)).toBe(true);
    expect(isAllowedUpdateUrl('http://example.com/a', true)).toBe(false);
    expect(isAllowedUpdateUrl('file:///C:/x.exe', true)).toBe(false);
  });

  it('the production config is either complete or has no update section', () => {
    const doc = JSON.parse(
      readFileSync(path.join(__dirname, '..', '..', 'config', 'forge.config.production.json'), 'utf8'),
    ) as { update?: unknown };
    // Either no key yet (updates off until the release owner adds one) or a complete, valid section.
    const u = doc.update as { manifest_url?: string; pinned_keys?: Record<string, string> } | undefined;
    if (u && Object.keys(u.pinned_keys ?? {}).length > 0)
      expect(parseUpdateConfig(doc, false)).not.toBeNull();
    if (u) expect(u.manifest_url).toMatch(/^https:\/\/github\.com\/StevTobs\/biotensor\/releases\//);
    expect(JSON.stringify(doc)).not.toMatch(/private|secret/i);
  });
});

describe('versions and canonical JSON', () => {
  it('compares plain x.y.z versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.2.0')).toBe(-1);
    expect(() => compareVersions('1.0.0-beta', '1.0.0')).toThrow(UpdateError);
  });

  it('matches the signing script byte for byte', () => {
    const doc = { b: [1, { z: 'ไทย', a: null }], a: true, c: 'x"\n/' };
    expect(canonicalJson(doc)).toBe(scriptCanonical(doc));
    expect(canonicalJson(doc)).toBe('{"a":true,"b":[1,{"a":null,"z":"ไทย"}],"c":"x\\"\\n/"}');
  });
});

describe('signature verification (BT-06.03.11)', () => {
  it('accepts a manifest signed with the pinned key', async () => {
    const m = await publish('0.2.0');
    const v = verifyManifest(asServed(m), config, 'vision-forge');
    expect(v.latest.version).toBe('0.2.0');
    expect(v.keyId).toBe(key.keyId);
  });

  it('refuses any change to a signed manifest', async () => {
    const m = (await publish('0.2.0')) as { latest: { installer: { sha256: string; url: string } } };
    for (const mutate of [
      (d: typeof m) => (d.latest.installer.sha256 = 'f'.repeat(64)),
      (d: typeof m) => (d.latest.installer.url = 'https://evil.example/x.exe'),
    ]) {
      const copy = JSON.parse(JSON.stringify(m)) as typeof m;
      mutate(copy);
      expect(() => verifyManifest(JSON.stringify(copy), config, 'vision-forge')).toThrow(
        expect.objectContaining({ code: UPDATE_ERROR.badSignature }),
      );
    }
  });

  it('refuses unsigned, unknown-key and other-product manifests', async () => {
    const m = await publish('0.2.0');
    const unsigned = { ...m };
    delete unsigned['signature'];
    expect(() => verifyManifest(JSON.stringify(unsigned), config, 'vision-forge')).toThrow(
      expect.objectContaining({ code: UPDATE_ERROR.badSignature }),
    );
    const other = keygen(keys);
    const byOther = await publish('0.2.0', null, other.file);
    expect(() => verifyManifest(JSON.stringify(byOther), config, 'vision-forge')).toThrow(
      expect.objectContaining({ code: UPDATE_ERROR.badSignature }),
    );
    // A validly signed manifest for another product must not update Forge.
    expect(() => verifyManifest(JSON.stringify(m), config, 'vision-runtime')).toThrow(
      expect.objectContaining({ code: UPDATE_ERROR.invalidManifest }),
    );
  });

  it('refuses garbage and oversized input', () => {
    expect(() => verifyManifest('not json', config, 'vision-forge')).toThrow(UpdateError);
    expect(() => verifyManifest('x'.repeat(300 * 1024), config, 'vision-forge')).toThrow(UpdateError);
  });

  it('the shared contract example has the same shape (schema in 07-SHARED)', () => {
    const example = readFileSync(
      path.join(
        __dirname,
        '..',
        '..',
        '..',
        '..',
        '07-SHARED',
        'api-contracts',
        'examples',
        'update-manifest.example.json',
      ),
      'utf8',
    );
    // signed with a key we do not have: shape is fine, signature is not
    expect(() => verifyManifest(example, config, 'vision-forge')).toThrow(
      expect.objectContaining({ code: UPDATE_ERROR.badSignature }),
    );
  });
});

describe('download integrity', () => {
  it('downloads to .part, checks size and SHA-256, and reuses a verified file', async () => {
    const m = verifyManifest(asServed(await publish('0.3.0')), config, 'vision-forge', true);
    const release = m.latest;
    const dir = path.join(work, 'dl1');
    const progress = vi.fn();
    const file = await downloadInstaller({
      fetch: fetchFn,
      release,
      product: 'vision-forge',
      dir,
      appVersion: '0.1.0',
      allowLoopback: true,
      onProgress: progress,
    });
    expect(path.basename(file)).toBe('BIOTENSOR-Vision-Forge-Setup-0.3.0.exe');
    expect(progress).toHaveBeenLastCalledWith(4096, 4096);
    requests = [];
    await downloadInstaller({
      fetch: fetchFn,
      release,
      product: 'vision-forge',
      dir,
      appVersion: '0.1.0',
      allowLoopback: true,
    });
    expect(requests).toEqual([]); // already there and verified
  });

  it('a tampered download is removed, not kept', async () => {
    const m = verifyManifest(asServed(await publish('0.3.1')), config, 'vision-forge', true);
    const url = m.latest.installer.url;
    files.set(new URL(url).pathname, Buffer.alloc(4096, 'evil'));
    const dir = path.join(work, 'dl2');
    await expect(
      downloadInstaller({
        fetch: fetchFn,
        release: { ...m.latest, installer: { ...m.latest.installer, url } },
        product: 'vision-forge',
        dir,
        appVersion: '0.1.0',
        allowLoopback: true,
      }),
    ).rejects.toMatchObject({ code: UPDATE_ERROR.integrity });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('stops when the server sends more than the signed size, or the disk is full', async () => {
    const m = verifyManifest(asServed(await publish('0.3.2')), config, 'vision-forge', true);
    const url = m.latest.installer.url;
    files.set(new URL(url).pathname, Buffer.alloc(9000, 1));
    const release = { ...m.latest, installer: { ...m.latest.installer, url } };
    const dir = path.join(work, 'dl3');
    await expect(
      downloadInstaller({
        fetch: fetchFn,
        release,
        product: 'vision-forge',
        dir,
        appVersion: '0.1.0',
        allowLoopback: true,
      }),
    ).rejects.toMatchObject({ code: UPDATE_ERROR.integrity });
    expect(readdirSync(dir)).toEqual([]);
    await expect(
      downloadInstaller({
        fetch: fetchFn,
        release,
        product: 'vision-forge',
        dir,
        appVersion: '0.1.0',
        allowLoopback: true,
        freeBytes: () => Promise.resolve(10),
      }),
    ).rejects.toMatchObject({ code: UPDATE_ERROR.diskSpace });
  });

  it('a lost connection is reported, not mistaken for success', async () => {
    const broken: FetchFn = () => Promise.reject(new Error('ECONNRESET'));
    const m = verifyManifest(asServed(await publish('0.3.3')), config, 'vision-forge', true);
    await expect(
      downloadInstaller({
        fetch: broken,
        release: m.latest,
        product: 'vision-forge',
        dir: path.join(work, 'dl4'),
        appVersion: '0.1.0',
        allowLoopback: true,
      }),
    ).rejects.toMatchObject({ code: UPDATE_ERROR.network });
  });
});

describe('Updater (BT-06.03.10 Auto Update, BT-06.03.12 Rollback)', () => {
  function make(version: string, dir: string, launch = vi.fn(() => Promise.resolve())) {
    const quit = vi.fn();
    const u = new Updater({
      config,
      product: 'vision-forge',
      currentVersion: version,
      dir,
      fetch: fetchFn,
      allowLoopback: true,
      launchInstaller: launch,
      quit,
    });
    return { u, quit, launch };
  }

  it('checks, downloads, installs silently and quits; the next start confirms the new version', async () => {
    const first = await publish('0.4.0');
    serve(await publish('0.5.0', first));
    const dir = path.join(work, 'u1');
    const { u, quit, launch } = make('0.4.0', dir);
    await u.init();
    const s = await u.check(true);
    expect(s.latest?.version).toBe('0.5.0');
    expect(s.phase).toBe('ready');
    expect(s.rollback).toBeNull(); // nothing older than 0.4.0 is listed
    await u.install();
    expect(launch).toHaveBeenCalledWith(
      path.join(dir, 'BIOTENSOR-Vision-Forge-Setup-0.5.0.exe'),
      INSTALLER_ARGS,
    );
    expect(INSTALLER_ARGS).toEqual(['/S', '--updated', '--force-run']);
    expect(quit).toHaveBeenCalled();
    // Restart as the new version.
    const after = make('0.5.0', dir).u;
    await after.init();
    expect(after.status().lastInstall).toEqual({ kind: 'update', from: '0.4.0', to: '0.5.0', ok: true });
    expect(after.status().error).toBeNull();
  });

  it('a failed install is reported at the next start', async () => {
    serve(await publish('0.6.0'));
    const dir = path.join(work, 'u2');
    const { u } = make('0.5.0', dir);
    await u.check(true);
    await u.install();
    const still = make('0.5.0', dir).u; // the installer did not replace the app
    await still.init();
    expect(still.status().lastInstall?.ok).toBe(false);
    expect(still.status().error?.code).toBe(UPDATE_ERROR.installFailed);
  });

  it('an installer that cannot start leaves the app running and nothing pending', async () => {
    serve(await publish('0.6.1'));
    const dir = path.join(work, 'u3');
    const launch = vi.fn(() => Promise.reject(new Error('spawn failed')));
    const { u, quit } = make('0.5.0', dir, launch);
    await u.check(true);
    const s = await u.install();
    expect(s.error?.code).toBe(UPDATE_ERROR.installFailed);
    expect(quit).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'))).toEqual({});
  });

  it('refuses to run an installer that changed after download', async () => {
    serve(await publish('0.6.2'));
    const dir = path.join(work, 'u4');
    const { u, launch } = make('0.5.0', dir);
    await u.check(true);
    writeFileSync(path.join(dir, 'BIOTENSOR-Vision-Forge-Setup-0.6.2.exe'), 'changed');
    const s = await u.install();
    expect(s.error?.code).toBe(UPDATE_ERROR.integrity);
    expect(launch).not.toHaveBeenCalled();
  });

  it('rolls back to the newest signed release older than the running one', async () => {
    const a = await publish('0.7.0');
    const b = await publish('0.8.0', a);
    serve(await publish('0.9.0', b));
    const dir = path.join(work, 'u5');
    const { u, launch } = make('0.9.0', dir);
    let s = await u.check();
    expect(s.phase).toBe('up-to-date');
    expect(s.latest).toBeNull();
    expect(s.rollback?.version).toBe('0.8.0');
    s = await u.download('rollback');
    expect(s.phase).toBe('ready');
    expect(s.target).toBe('rollback');
    await u.install();
    expect(launch).toHaveBeenCalledWith(
      path.join(dir, 'BIOTENSOR-Vision-Forge-Setup-0.8.0.exe'),
      INSTALLER_ARGS,
    );
    const back = make('0.8.0', dir).u;
    await back.init();
    expect(back.status().lastInstall).toEqual({ kind: 'rollback', from: '0.9.0', to: '0.8.0', ok: true });
    // Only the installer of the running version is kept.
    expect(readdirSync(dir).filter((n) => n.endsWith('.exe'))).toEqual([
      'BIOTENSOR-Vision-Forge-Setup-0.8.0.exe',
    ]);
  });

  it('network down: an error to show, nothing downloaded', async () => {
    const dir = path.join(work, 'u6');
    const u = new Updater({
      config,
      product: 'vision-forge',
      currentVersion: '0.1.0',
      dir,
      fetch: () => Promise.reject(new Error('offline')),
      allowLoopback: true,
      launchInstaller: () => Promise.resolve(),
      quit: () => undefined,
    });
    const s = await u.check(true);
    expect(s.phase).toBe('error');
    expect(s.error?.code).toBe(UPDATE_ERROR.network);
    expect(existsSync(dir)).toBe(false);
  });

  it('without an update config nothing is fetched', async () => {
    const fetchSpy = vi.fn();
    const u = new Updater({
      config: null,
      product: 'vision-forge',
      currentVersion: '0.1.0',
      dir: path.join(work, 'u7'),
      fetch: fetchSpy,
      allowLoopback: false,
      launchInstaller: () => Promise.resolve(),
      quit: () => undefined,
    });
    const s = await u.check(true);
    expect(s.configured).toBe(false);
    expect(s.error?.code).toBe(UPDATE_ERROR.notConfigured);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('the signing script refuses to put a private key inside the repository', () => {
    expect(() => keygen(path.join(__dirname, 'keys-here'))).toThrow(/inside the repository/);
  });
});

describe('BUG-02: the installer starts only after the close guard allowed the app to close', () => {
  /** An updater with a downloaded, verified installer, ready to install; `order` records the hand-off steps. */
  async function ready(
    name: string,
    prepareQuit: () => Promise<boolean>,
    launchFails = false,
    onAbort: () => void = () => undefined,
  ) {
    serve(await publish(`1.${name}.0`));
    const dir = path.join(work, `bug02-${name}`);
    const order: string[] = [];
    const logs: string[] = [];
    const launch = vi.fn(() => {
      order.push('launch');
      return launchFails ? Promise.reject(new Error('spawn failed')) : Promise.resolve();
    });
    const quit = vi.fn(() => {
      order.push('quit');
    });
    const abortQuit = vi.fn(() => {
      order.push('abort');
      onAbort();
    });
    const u = new Updater({
      config,
      product: 'vision-forge',
      currentVersion: '0.5.0',
      dir,
      fetch: fetchFn,
      allowLoopback: true,
      launchInstaller: launch,
      prepareQuit: () => {
        order.push('prepare');
        return prepareQuit();
      },
      abortQuit,
      quit,
      log: (_level, event) => logs.push(event),
    });
    await u.check(true);
    expect(u.status().phase).toBe('ready');
    /** Waits until install() has reached the close guard question. */
    const asked = async (times = 1): Promise<void> => {
      for (let i = 0; i < 200 && order.filter((x) => x === 'prepare').length < times; i += 1)
        await new Promise((res) => setTimeout(res, 10));
    };
    const pending = () =>
      existsSync(path.join(dir, 'state.json')) && readFileSync(path.join(dir, 'state.json'), 'utf8');
    /** From now on the update state file cannot be written (a folder is in the way of its temp file). */
    const breakState = () => {
      mkdirSync(path.join(dir, 'state.json.tmp'), { recursive: true });
    };
    return { u, launch, quit, abortQuit, order, logs, pending, asked, breakState };
  }

  it('cancel close: no installer, no quit, nothing pending, still ready to install later', async () => {
    const r = await ready('1', () => Promise.resolve(false));
    const s = await r.u.install();
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.quit).not.toHaveBeenCalled();
    expect(r.order).toEqual(['prepare']);
    expect(s.phase).toBe('ready');
    expect(s.error).toBeNull();
    expect(r.pending() || '{}').not.toMatch(/pending/);
    expect(r.logs).toContain('update_install_cancelled');
  });

  it('save succeeds: prepare, then the installer, then quit (in that order)', async () => {
    const r = await ready('2', () => new Promise((resolve) => setTimeout(() => resolve(true), 30)));
    await r.u.install();
    expect(r.order).toEqual(['prepare', 'launch', 'quit']);
  });

  it('save failed and the user has not decided: the installer does not start', async () => {
    let decide: (v: boolean) => void = () => undefined;
    const r = await ready('3', () => new Promise((resolve) => (decide = resolve)));
    const run = r.u.install();
    await r.asked();
    await new Promise((res) => setTimeout(res, 30));
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.pending() || '{}').not.toMatch(/pending/); // nothing recorded as installing yet
    decide(false);
    await run;
    expect(r.launch).not.toHaveBeenCalled();
  });

  it('repeated install requests while the close is decided: asked once, one installer at most', async () => {
    let decide: (v: boolean) => void = () => undefined;
    const r = await ready('4', () => new Promise((resolve) => (decide = resolve)));
    const a = r.u.install();
    const b = r.u.install();
    const c = r.u.install();
    await r.asked();
    decide(true);
    await Promise.all([a, b, c]);
    expect(r.order.filter((x) => x === 'prepare')).toHaveLength(1);
    expect(r.launch).toHaveBeenCalledTimes(1);
  });

  it('installer launch failure after the close was allowed: abortQuit, no quit, error shown', async () => {
    const r = await ready('5', () => Promise.resolve(true), true);
    const s = await r.u.install();
    expect(r.order).toEqual(['prepare', 'launch', 'abort']);
    expect(r.quit).not.toHaveBeenCalled();
    expect(s.error?.code).toBe(UPDATE_ERROR.installFailed);
  });

  it('QA-01: the update state cannot be written after the close was allowed: abortQuit, no installer, no quit', async () => {
    const r: Awaited<ReturnType<typeof ready>> = await ready('7', () => {
      r.breakState(); // the close was granted; now preparing the update fails
      return Promise.resolve(true);
    });
    const s = await r.u.install();
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.quit).not.toHaveBeenCalled();
    expect(r.order).toEqual(['prepare', 'abort']);
    expect(s.phase).toBe('error');
    expect(s.error?.code).toBe(UPDATE_ERROR.installFailed);
    expect(r.pending() || '{}').not.toMatch(/pending/);
  });

  it('QA-01 with the real close guard: after a failed preparation the next window close is asked again (edits protected)', async () => {
    const sent: number[] = [];
    const host = {
      sendRequest: (id: number) => {
        sent.push(id);
        return true;
      },
      closeWindow: vi.fn(),
      quitApp: vi.fn(),
      askNative: () => Promise.resolve(false),
      startTimer: () => () => undefined,
      log: vi.fn(),
    };
    const guard = new CloseGuard(host);
    guard.arm();
    const r: Awaited<ReturnType<typeof ready>> = await ready(
      '8',
      () => {
        const p = guard.prepareQuit();
        guard.answer(sent.at(-1) ?? 0, 'close'); // edits saved and confirmed
        r.breakState();
        return p;
      },
      false,
      () => {
        guard.abortQuit();
      },
    );
    await r.u.install();
    expect(r.launch).not.toHaveBeenCalled();
    expect(guard.state).toBe('idle'); // the grant was given back
    expect(host.log).toHaveBeenCalledWith('info', 'close_quit_aborted');
    // new edits after the failed update: the next close asks the renderer, it does not slip through
    expect(guard.requestClose()).toBe(false);
    expect(sent).toHaveLength(2);
    expect(host.closeWindow).not.toHaveBeenCalled();
    guard.answer(sent.at(-1) ?? 0, 'close'); // the renderer saved them: only now the window closes
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('with the real close guard: renderer cancels -> no installer; renderer saves -> installer, then the window closes', async () => {
    const sent: number[] = [];
    const host = {
      sendRequest: (id: number) => {
        sent.push(id);
        return true;
      },
      closeWindow: vi.fn(),
      quitApp: vi.fn(),
      askNative: () => Promise.resolve(false),
      startTimer: () => () => undefined,
      log: () => undefined,
    };
    const guard = new CloseGuard(host);
    guard.arm();
    const r = await ready('6', () => guard.prepareQuit());
    let run = r.u.install();
    await r.asked(1);
    guard.answer(sent.at(-1) ?? 0, 'busy');
    guard.answer(sent.at(-1) ?? 0, 'cancel');
    await run;
    expect(r.launch).not.toHaveBeenCalled();
    run = r.u.install();
    await r.asked(2);
    expect(r.launch).not.toHaveBeenCalled(); // asked again, not started yet
    guard.answer(sent.at(-1) ?? 0, 'close'); // saved and confirmed by the host
    await run;
    expect(r.order).toEqual(['prepare', 'prepare', 'launch', 'quit']);
    // the updater's quit -> before-quit + window close: goes through without a new question
    guard.beforeQuit();
    expect(guard.requestClose()).toBe(true);
    expect(sent).toHaveLength(2);
  });
});
