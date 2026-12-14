import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { KEEP_DAYS, LogFile, MAX_DAY_BYTES, redact } from '../../electron/main/log-file';
import { SystemLogs } from '../../renderer/src/settings/SystemLogs';
import { installBridge, removeBridge } from '../helpers/bridge';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'bt-logs-'));

describe('BT-04.01.16 log file', () => {
  it('masks secrets and e-mail addresses at any depth', () => {
    const out = redact({
      event: 'sign_in',
      password: 'p@ss',
      nested: { access_token: 'abc', note: 'user a.b@example.com said hi', list: [{ apiKey: 'k' }] },
      header: 'Authorization: Bearer eyJabc.def',
    });
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/p@ss|abc"|a\.b@example\.com|eyJabc|"k"/);
    expect(text).toContain('[redacted]');
    expect(text).toContain('[email]');
  });

  it('writes one file a day, keeps the newest lines and exports them', async () => {
    const dir = tmp();
    let now = new Date('2026-12-10T08:00:00Z');
    const log = new LogFile(dir, () => now);
    log.write({ level: 'info', event: 'a', password: 'x' });
    now = new Date('2026-12-11T08:00:00Z');
    log.write({ level: 'warn', event: 'b' });
    expect(readdirSync(dir).sort()).toEqual(['forge-2026-12-10.log', 'forge-2026-12-11.log']);
    const recent = await log.recent(10);
    expect(recent).toHaveLength(2);
    expect(recent[1]).toContain('"event":"b"');
    expect(recent.join('')).not.toContain('"x"');
    const target = path.join(dir, 'export.txt');
    await log.exportTo(target, 'HEADER');
    const exported = readFileSync(target, 'utf8');
    expect(exported.startsWith('HEADER')).toBe(true);
    expect(exported).toContain('# forge-2026-12-10.log');
  });

  it(`deletes files older than ${String(KEEP_DAYS)} days and stops at the daily size cap`, () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'forge-2026-11-01.log'), 'old\n');
    writeFileSync(path.join(dir, 'other.txt'), 'kept');
    const log = new LogFile(dir, () => new Date('2026-12-14T00:00:00Z'));
    expect(log.prune()).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(['other.txt']);
    writeFileSync(path.join(dir, 'forge-2026-12-14.log'), 'x'.repeat(MAX_DAY_BYTES));
    log.write({ event: 'over' });
    expect(readFileSync(path.join(dir, 'forge-2026-12-14.log'), 'utf8')).not.toContain('over');
  });

  it('a folder it cannot write to does not throw', () => {
    const dir = tmp();
    const blocker = path.join(dir, 'file');
    writeFileSync(blocker, '');
    const log = new LogFile(path.join(blocker, 'logs'));
    expect(() => {
      log.write({ event: 'x' });
      log.write({ event: 'y' });
    }).not.toThrow();
  });
});

describe('BT-04.01.16 System Logs on the Settings page', () => {
  afterEach(() => {
    removeBridge();
  });

  it('shows recent lines, opens the folder and exports', async () => {
    const bridge = installBridge();
    render(<SystemLogs />);
    await userEvent.click(screen.getByTestId('logs-show'));
    expect(await screen.findByTestId('logs-lines')).toHaveTextContent('app_started');
    await userEvent.click(screen.getByTestId('logs-open'));
    expect(bridge.app.openLogsFolder).toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('logs-export'));
    expect(await screen.findByTestId('logs-exported')).toBeInTheDocument();
  });
});
