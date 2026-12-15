/**
 * BT-04.01.16 System Logs: JSON lines in <userData>/logs/forge-YYYY-MM-DD.log, from the main process and the
 * engine host. Kept 14 days, at most 10 MB a day. Values that look like secrets (passwords, tokens, keys) and
 * e-mail addresses are masked before writing. Logs never leave the machine unless the user exports them.
 */
import { appendFileSync, mkdirSync, promises as fs, readdirSync, statSync, unlinkSync } from 'node:fs';
import * as path from 'node:path';

export const KEEP_DAYS = 14;
export const MAX_DAY_BYTES = 10 * 1024 * 1024;
const FILE = /^forge-(\d{4}-\d{2}-\d{2})\.log$/;
const SECRET_KEY = /pass(word)?|token|secret|authorization|api[-_]?key|private|cookie|license_key/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER = /(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;

/** Masks secret-looking fields and e-mail addresses, at any depth. */
export function redact(value: unknown, key = '', depth = 0): unknown {
  if (key && SECRET_KEY.test(key)) return '[redacted]';
  if (typeof value === 'string') return value.replace(BEARER, '$1[redacted]').replace(EMAIL, '[email]');
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, '', depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redact(v, k, depth + 1);
  return out;
}

const day = (d: Date): string => d.toISOString().slice(0, 10);

export class LogFile {
  private failed = false;

  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private file(d = this.now()): string {
    return path.join(this.dir, `forge-${day(d)}.log`);
  }

  write(record: Record<string, unknown>): void {
    if (this.failed) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      const file = this.file();
      let size = 0;
      try {
        size = statSync(file).size;
      } catch {
        /* new file */
      }
      if (size >= MAX_DAY_BYTES) return;
      const line = JSON.stringify(redact({ ts: this.now().toISOString(), ...record }));
      appendFileSync(file, line.slice(0, 8000) + '\n', 'utf8');
    } catch {
      this.failed = true; // a full or read-only disk must not break the app
    }
  }

  /** Deletes files older than KEEP_DAYS. */
  prune(): number {
    let removed = 0;
    const cutoff = day(new Date(this.now().getTime() - KEEP_DAYS * 86_400_000));
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      const m = FILE.exec(name);
      if (m?.[1] && m[1] < cutoff) {
        try {
          unlinkSync(path.join(this.dir, name));
          removed++;
        } catch {
          /* in use: next start */
        }
      }
    }
    return removed;
  }

  private async files(): Promise<string[]> {
    try {
      return (await fs.readdir(this.dir)).filter((n) => FILE.test(n)).sort();
    } catch {
      return [];
    }
  }

  /** The last `n` lines across the newest files (for the Settings page). */
  async recent(n = 200): Promise<string[]> {
    const out: string[] = [];
    for (const name of (await this.files()).reverse()) {
      const lines = (await fs.readFile(path.join(this.dir, name), 'utf8')).split('\n').filter(Boolean);
      out.unshift(...lines.slice(-(n - out.length)));
      if (out.length >= n) break;
    }
    return out.slice(-n);
  }

  /** Copies every kept log into one text file the user chose (to send to support). */
  async exportTo(target: string, header: string): Promise<void> {
    const parts = [header];
    for (const name of await this.files())
      parts.push(`# ${name}`, await fs.readFile(path.join(this.dir, name), 'utf8'));
    await fs.writeFile(target, parts.join('\n'), 'utf8');
  }
}
