/**
 * The Python host process: JSON-RPC 2.0 over stdio, one message per line.
 *
 * - Started on demand; restarted on the next call after it stops (at most 3 times a minute, then "failed").
 * - Every call has a timeout; a stopped process fails its pending calls instead of leaving them hanging.
 * - Notifications (stream frames, stream status, GPU progress) are passed to `onEvent`.
 * - Parameters are never logged (sign-in carries a password, an RTSP address may carry one).
 */
import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process';
import type { Result, RuntimeError } from '../../shared/ipc';
import type { LaunchPlan } from './launch';

export const HOST_UNAVAILABLE = 'BT-RUN-0001';
export const HOST_TIMEOUT = 'BT-RUN-0002';
export const HOST_STOPPED = 'BT-RUN-0003';

const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
const READY_TIMEOUT_MS = 60_000;
const MAX_LINE = 32 * 1024 * 1024; // a 1280 px JPEG frame with masks fits easily

export type HostState = 'idle' | 'starting' | 'ready' | 'stopped' | 'failed' | 'unavailable';
export type SpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;
type Logger = (level: 'info' | 'warn' | 'error', event: string, extra?: Record<string, unknown>) => void;

interface Pending {
  resolve: (r: Result<unknown>) => void;
  timer: NodeJS.Timeout;
}

export function toRuntimeError(body: unknown): RuntimeError {
  const b = (body ?? {}) as { message?: unknown; data?: { code?: unknown; message?: unknown } };
  const code = typeof b.data?.code === 'string' ? b.data.code.slice(0, 16) : 'BT-RUN-0399';
  const raw = typeof b.data?.message === 'string' ? b.data.message : b.message;
  return { code, message: typeof raw === 'string' ? raw.slice(0, 500) : 'Runtime error' };
}

export class HostClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<boolean> | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private restarts: number[] = [];
  private outBuf = '';
  private errBuf = '';
  private stopping = false;
  state: HostState;

  constructor(
    private readonly plan: LaunchPlan | null,
    private readonly spawnFn: SpawnFn,
    private readonly log: Logger,
    private readonly onEvent: (method: string, params: unknown) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.state = plan ? 'idle' : 'unavailable';
  }

  async call<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Result<T>> {
    if (!(await this.ensureStarted())) {
      return { ok: false, error: { code: HOST_UNAVAILABLE, message: 'The Runtime engine could not start.' } };
    }
    const proc = this.proc;
    if (!proc) return { ok: false, error: { code: HOST_STOPPED, message: 'The Runtime engine stopped.' } };
    const id = this.nextId++;
    return new Promise<Result<T>>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.log('warn', 'host_timeout', { method });
        resolve({
          ok: false,
          error: { code: HOST_TIMEOUT, message: 'The Runtime engine did not answer in time.' },
        });
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (r: Result<unknown>) => void, timer });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  private setState(state: HostState): void {
    this.state = state;
    this.onEvent('host.state', { state });
  }

  private ensureStarted(): Promise<boolean> {
    if (this.proc && this.state === 'ready') return Promise.resolve(true);
    if (!this.plan || this.state === 'failed' || this.state === 'unavailable') return Promise.resolve(false);
    if (this.starting) return this.starting;
    const t = this.now();
    this.restarts = this.restarts.filter((x) => t - x < RESTART_WINDOW_MS);
    if (this.restarts.length >= MAX_RESTARTS) {
      this.setState('failed');
      this.log('error', 'host_failed', { reason: 'too many restarts' });
      return Promise.resolve(false);
    }
    this.restarts.push(t);
    this.starting = this.start(this.plan).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private start(plan: LaunchPlan): Promise<boolean> {
    this.setState('starting');
    this.stopping = false;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = this.spawnFn(plan.command, plan.args, {
          cwd: plan.cwd,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
          windowsHide: true,
        });
      } catch {
        this.setState('stopped');
        done(false);
        return;
      }
      this.proc = proc;
      this.outBuf = '';
      this.errBuf = '';
      const timer = setTimeout(() => {
        this.log('error', 'host_start_timeout');
        proc.kill();
        done(false);
      }, READY_TIMEOUT_MS);
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        this.outBuf += chunk;
        if (this.outBuf.length > MAX_LINE && !this.outBuf.includes('\n')) {
          this.log('error', 'host_line_too_long');
          this.outBuf = '';
          proc.kill();
          return;
        }
        let nl: number;
        while ((nl = this.outBuf.indexOf('\n')) >= 0) {
          const line = this.outBuf.slice(0, nl).trim();
          this.outBuf = this.outBuf.slice(nl + 1);
          if (!line) continue;
          let msg: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
          try {
            msg = JSON.parse(line) as typeof msg;
          } catch {
            this.log('warn', 'host_bad_line');
            continue;
          }
          if (msg.method === 'ready') {
            this.setState('ready');
            done(true);
          } else if (typeof msg.method === 'string') {
            this.onEvent(msg.method, msg.params);
          } else if (typeof msg.id === 'number') {
            const p = this.pending.get(msg.id);
            if (!p) continue;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            p.resolve(
              'error' in msg
                ? { ok: false, error: toRuntimeError(msg.error) }
                : { ok: true, value: msg.result },
            );
          }
        }
      });
      proc.stderr.on('data', (chunk: string) => {
        this.errBuf += chunk;
        let nl: number;
        while ((nl = this.errBuf.indexOf('\n')) >= 0) {
          const line = this.errBuf.slice(0, nl).trim().slice(0, 2000);
          this.errBuf = this.errBuf.slice(nl + 1);
          if (line) this.log('info', 'host_log', { line });
        }
        if (this.errBuf.length > 64 * 1024) this.errBuf = '';
      });
      proc.on('error', () => {
        this.log('error', 'host_spawn_error');
        this.onExit(proc);
        done(false);
      });
      proc.on('exit', (code) => {
        this.log(this.stopping ? 'info' : 'warn', 'host_exit', { code });
        this.onExit(proc);
        done(false);
      });
    });
  }

  private onExit(proc: ChildProcessWithoutNullStreams): void {
    if (this.proc !== proc) return;
    this.proc = null;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: { code: HOST_STOPPED, message: 'The Runtime engine stopped.' } });
      this.pending.delete(id);
    }
    if (this.state !== 'failed') this.setState('stopped');
  }

  /** Stop the process (app quit, or restart after the GPU pack changed). */
  stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return Promise.resolve();
    this.stopping = true;
    return new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        proc.kill();
        resolve();
      }, 5000);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      proc.stdin.end(); // host leaves its read loop, stops streams and closes the model
    });
  }

  /** Restart on purpose: does not count against the crash limit. */
  async restart(): Promise<boolean> {
    await this.stop();
    this.restarts = [];
    if (this.state === 'failed') this.state = 'stopped';
    return this.ensureStarted();
  }
}
