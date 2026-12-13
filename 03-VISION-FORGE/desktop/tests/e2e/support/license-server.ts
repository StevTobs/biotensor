/**
 * A real BT-03 License Server for E2E tests, run locally from the engine host's virtual environment
 * (03-VISION-FORGE/host/.venv, which has bt-license-server as a dev dependency).
 *
 * Synthetic data only: `seed-demo` creates sample organisations (sample1..4@example.com) and new accounts
 * use example.com addresses. Database, keys and the generated test password live in a temp folder that is
 * deleted afterwards. Loopback only.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const HOST_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'host');
const SCRIPTS = path.join(HOST_DIR, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
export const PYTHON = path.join(SCRIPTS, process.platform === 'win32' ? 'python.exe' : 'python');
const ADMIN = path.join(SCRIPTS, process.platform === 'win32' ? 'bt-license-admin.exe' : 'bt-license-admin');

export interface LicenseServer {
  url: string;
  /** Password of the seeded sample users (generated per run, test only). */
  password: string;
  configPath: string;
  dir: string;
  /** Stops the server and deletes its data. */
  stop(): Promise<void>;
  /** Stops only the process (data kept): the server is unreachable until start(). */
  pause(): Promise<void>;
  start(): Promise<void>;
  /** Registers and verifies a new account (no licence yet). */
  newAccount(): Promise<string>;
}

async function waitReady(url: string, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${url}/readyz`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('licence server did not become ready');
}

export async function startLicenseServer(port: number): Promise<LicenseServer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'bt-forge-licsrv-'));
  const password = `Sample-${randomBytes(9).toString('base64url')}`;
  const url = `http://127.0.0.1:${String(port)}`;
  const dbPath = path.join(dir, 'license.db').replace(/\\/g, '/');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BT_LICENSE_ENV: 'local',
    BT_LICENSE_DATABASE_URL: `sqlite:///${dbPath}`,
    BT_LICENSE_KEYS_DIR: path.join(dir, 'keys'),
    BT_LICENSE_PUBLIC_BASE_URL: url,
    BT_LICENSE_RATE_LIMITS: 'false',
    BT_LICENSE_NEW_STAFF_PASSWORD: password,
    PYTHONUTF8: '1',
  };

  const admin = (...args: string[]): string => {
    const r = spawnSync(ADMIN, args, { env, encoding: 'utf8', cwd: dir });
    if (r.status !== 0) throw new Error(`bt-license-admin ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
  admin('migrate');
  const keysOut = admin('keys', 'init');
  const keyId = /lease key: created (\S+)/.exec(keysOut)?.[1];
  const publicKey = /public key \(pin this in client builds\): (\S+)/.exec(keysOut)?.[1];
  if (!keyId || !publicKey) throw new Error('could not read the lease public key');
  admin('seed-demo');

  const configPath = path.join(dir, 'forge.config.e2e.json');
  writeFileSync(
    configPath,
    JSON.stringify({ environment: 'e2e', license: { base_url: url, pinned_keys: { [keyId]: publicKey } } }),
  );

  let proc: ChildProcess | null = null;
  const start = async (): Promise<void> => {
    proc = spawn(
      PYTHON,
      [
        '-m',
        'uvicorn',
        'bt_license_server.app:create_app',
        '--factory',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
      ],
      { env, cwd: dir, stdio: 'ignore', windowsHide: true },
    );
    await waitReady(url);
  };
  const stop = async (): Promise<void> => {
    const p = proc;
    proc = null;
    if (!p || p.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      p.once('exit', () => {
        resolve();
      });
      // The venv python.exe on Windows is a launcher with a child interpreter: stop the whole tree.
      if (process.platform === 'win32' && p.pid !== undefined) {
        spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
      } else p.kill();
    });
  };

  const newAccount = async (): Promise<string> => {
    const email = `user-${randomBytes(4).toString('hex')}@example.com`;
    const r = await fetch(`${url}/v1/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        name: 'Sample User',
        organization: 'Sample E2E Org',
        accept_terms_version: '2026-12',
      }),
    });
    if (r.status !== 202) throw new Error(`register failed: ${String(r.status)}`);
    // Local server: verification mail is kept in the dev outbox table.
    const q = spawnSync(
      PYTHON,
      [
        '-c',
        'import re,sqlite3,sys;b=sqlite3.connect(sys.argv[1]).execute("select body from email_outbox where to_addr=? order by id desc",(sys.argv[2],)).fetchone()[0];print(re.search(r"token=([A-Za-z0-9_-]+)",b).group(1))',
        dbPath,
        email,
      ],
      { encoding: 'utf8' },
    );
    const token = q.stdout.trim();
    if (!token) throw new Error(`no verification token: ${q.stderr}`);
    const v = await fetch(`${url}/v1/accounts/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (v.status !== 204) throw new Error(`verify failed: ${String(v.status)}`);
    return email;
  };

  await start();
  return {
    url,
    password,
    configPath,
    dir,
    start,
    newAccount,
    pause: stop,
    stop: async () => {
      await stop();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
}
