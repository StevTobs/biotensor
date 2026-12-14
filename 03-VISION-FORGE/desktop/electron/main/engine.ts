/**
 * Engine host process manager: JSON-RPC 2.0 over stdio, one message per line (AI_ENGINE_ARCHITECTURE.md).
 *
 * - The process is started on demand and restarted on the next call after it stops, at most
 *   MAX_RESTARTS times per RESTART_WINDOW_MS; after that the engine is reported as failed.
 * - Every call has a timeout; a stopped process fails its pending calls instead of leaving them hanging.
 * - Parameters are never logged (sign-in carries a password). The host's stderr is already JSON lines.
 */
import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process';
import type { ForgeError, ForgeResult } from '../../shared/ipc';
import type { LaunchPlan } from './engine-launch';

export const ENGINE_UNAVAILABLE = 'BT-ENG-0001';
export const ENGINE_TIMEOUT = 'BT-ENG-0002';
export const ENGINE_STOPPED = 'BT-ENG-0003';

const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
const HELLO_TIMEOUT_MS = 60_000; // the first `uv run` in development can take a while
const MAX_LINE = 4 * 1024 * 1024;

export type EngineState = 'idle' | 'starting' | 'ready' | 'stopped' | 'failed' | 'unavailable';

export type SpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;

type Logger = (level: 'info' | 'warn' | 'error', event: string, extra?: Record<string, unknown>) => void;

interface Pending {
  method: string;
  resolve: (r: ForgeResult<unknown>) => void;
  timer: NodeJS.Timeout;
}

interface RpcErrorBody {
  code?: unknown;
  message?: unknown;
  data?: {
    code?: unknown;
    message?: unknown;
    used?: unknown;
    allowed?: unknown;
    reason?: unknown;
    feature?: unknown;
    same_computer?: unknown;
    read_only_reason?: unknown;
    classes?: unknown;
    min_per_class?: unknown;
    engine_code?: unknown;
  };
}

function toForgeError(body: RpcErrorBody): ForgeError {
  const data = body.data ?? {};
  const err: ForgeError = {
    code: typeof data.code === 'string' ? data.code : `RPC-${String(body.code)}`,
    message: typeof body.message === 'string' ? body.message.slice(0, 500) : 'engine error',
  };
  if (typeof data.used === 'number') err.used = data.used;
  if (typeof data.allowed === 'number') err.allowed = data.allowed;
  if (typeof data.reason === 'string') err.reason = data.reason.slice(0, 64);
  if (typeof data.feature === 'string') err.feature = data.feature.slice(0, 64);
  if (typeof data.same_computer === 'boolean') err.same_computer = data.same_computer;
  if (Array.isArray(data.classes))
    err.classes = data.classes.filter((c): c is string => typeof c === 'string').slice(0, 10);
  if (typeof data.min_per_class === 'number') err.min_per_class = data.min_per_class;
  if (typeof data.engine_code === 'string') err.engine_code = data.engine_code.slice(0, 16);
  if (
    data.read_only_reason === 'licence' ||
    data.read_only_reason === 'newer_schema' ||
    data.read_only_reason === 'folder_read_only'
  )
    err.read_only_reason = data.read_only_reason;
  return err;
}

export class EngineClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<boolean> | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private restarts: number[] = [];
  private stdoutBuf = '';
  private stderrBuf = '';
  private stopping = false;
  state: EngineState;
  hello: Record<string, unknown> | null = null;

  constructor(
    private readonly plan: LaunchPlan | null,
    private readonly spawnFn: SpawnFn,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.state = plan ? 'idle' : 'unavailable';
  }

  /** Calls a method; starts or restarts the process when needed. Never throws. */
  async call<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<ForgeResult<T>> {
    if (!(await this.ensureStarted())) {
      return { ok: false, error: { code: ENGINE_UNAVAILABLE, message: 'AI Engine is not available' } };
    }
    return this.send<T>(method, params, timeoutMs);
  }

  private send<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<ForgeResult<T>> {
    const proc = this.proc;
    if (!proc)
      return Promise.resolve({ ok: false, error: { code: ENGINE_STOPPED, message: 'engine stopped' } });
    const id = this.nextId++;
    return new Promise<ForgeResult<T>>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.log('warn', 'engine_timeout', { method, ms: timeoutMs });
        resolve({ ok: false, error: { code: ENGINE_TIMEOUT, message: 'AI Engine did not answer in time' } });
      }, timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (r: ForgeResult<unknown>) => void, timer });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  private ensureStarted(): Promise<boolean> {
    if (this.proc && this.state === 'ready') return Promise.resolve(true);
    if (this.starting) return this.starting;
    if (!this.plan || this.state === 'failed' || this.stopping) return Promise.resolve(false);
    const now = this.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.restarts.length >= MAX_RESTARTS) {
      this.state = 'failed';
      this.log('error', 'engine_failed', { restarts: this.restarts.length });
      return Promise.resolve(false);
    }
    this.restarts.push(now);
    this.starting = this.start(this.plan).finally(() => (this.starting = null));
    return this.starting;
  }

  private async start(plan: LaunchPlan): Promise<boolean> {
    this.state = 'starting';
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = this.spawnFn(plan.command, plan.args, {
        cwd: plan.cwd,
        windowsHide: true,
        env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      });
    } catch (e) {
      this.state = 'stopped';
      this.log('error', 'engine_spawn_failed', { error: e instanceof Error ? e.message : String(e) });
      return false;
    }
    this.proc = proc;
    this.stdoutBuf = '';
    this.stderrBuf = '';
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.onStdout(chunk);
    });
    proc.stderr.on('data', (chunk: string) => {
      this.onStderr(chunk);
    });
    proc.stdin.on('error', () => {
      /* reported through 'exit' */
    });
    proc.on('error', (e) => {
      this.log('error', 'engine_process_error', { error: e.message });
      this.onExit(proc, null);
    });
    proc.on('exit', (code) => {
      this.onExit(proc, code);
    });

    const hello = await this.send<Record<string, unknown>>('engine.hello', {}, HELLO_TIMEOUT_MS);
    if (!hello.ok || this.proc !== proc) {
      this.log('error', 'engine_hello_failed', { code: hello.ok ? 'replaced' : hello.error.code });
      this.kill(proc);
      return false;
    }
    this.hello = hello.value;
    this.state = 'ready';
    this.log('info', 'engine_ready', { version: hello.value['version'], pid: proc.pid });
    return true;
  }

  private onStdout(chunk: string): void {
    this.stdoutBuf += chunk;
    if (this.stdoutBuf.length > MAX_LINE && !this.stdoutBuf.includes('\n')) {
      this.log('error', 'engine_line_too_long');
      this.stdoutBuf = '';
      return;
    }
    let nl: number;
    while ((nl = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      this.log('warn', 'engine_non_json_stdout', { length: line.length });
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    const { id, result, error } = msg as { id?: unknown; result?: unknown; error?: RpcErrorBody };
    if (typeof id !== 'number') return; // notifications are not used yet
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(error ? { ok: false, error: toForgeError(error) } : { ok: true, value: result });
  }

  private onStderr(chunk: string): void {
    this.stderrBuf += chunk;
    let nl: number;
    while ((nl = this.stderrBuf.indexOf('\n')) >= 0) {
      const line = this.stderrBuf.slice(0, nl).trim();
      this.stderrBuf = this.stderrBuf.slice(nl + 1);
      if (line) console.error(JSON.stringify({ source: 'engine', line: line.slice(0, 2000) }));
    }
    if (this.stderrBuf.length > MAX_LINE) this.stderrBuf = '';
  }

  private onExit(proc: ChildProcessWithoutNullStreams, code: number | null): void {
    if (this.proc !== proc) return;
    this.proc = null;
    this.hello = null;
    if (this.state !== 'failed') this.state = 'stopped';
    if (!this.stopping) this.log('warn', 'engine_exited', { code });
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: { code: ENGINE_STOPPED, message: 'AI Engine stopped' } });
      this.pending.delete(id);
    }
  }

  private kill(proc: ChildProcessWithoutNullStreams): void {
    try {
      proc.stdin.end();
    } catch {
      /* already closed */
    }
    const t = setTimeout(() => {
      if (proc.exitCode === null) proc.kill();
    }, 2000);
    t.unref();
  }

  /** Called when the app quits: closing stdin lets the host finish and exit by itself. */
  stop(): void {
    this.stopping = true;
    if (this.proc) this.kill(this.proc);
  }
}
