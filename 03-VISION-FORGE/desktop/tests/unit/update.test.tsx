import { mkdtempSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { UpdateOffer } from '../../shared/ipc';
import { sanitizeLicenseParams } from '../../electron/main/license-params';
import { checkInstaller } from '../../electron/main/update-install';
import { UpdateStatus } from '../../renderer/src/views/UpdateStatus';
import { installBridge, licenseBridge, ok, removeBridge } from '../helpers/bridge';

// BT-06.03.10 Auto Update / BT-06.03.11 Update Signature Verification — all values are sample data.

const BYTES = Buffer.from('BIOTENSOR sample installer bytes (not a real program)');
const SHA = createHash('sha256').update(BYTES).digest('hex');

function offer(over: Partial<UpdateOffer> = {}): UpdateOffer {
  return {
    version: '0.2.0',
    channel: 'stable',
    released_at: '2026-12-16',
    release_notes: 'Sample notes (ตัวอย่าง)',
    min_supported_version: null,
    download_page: 'https://biotensor.tech/download/',
    mandatory: false,
    files: [
      {
        platform: 'windows-x64',
        file_name: 'BIOTENSOR-Vision-Forge-Setup-0.2.0.exe',
        sha256: SHA,
        size: BYTES.length,
      },
    ],
    ...over,
  };
}

afterEach(() => {
  removeBridge();
});

describe('installer check (main process)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'btupd-'));
  const good = path.join(dir, 'setup.exe');
  writeFileSync(good, BYTES);
  const bad = path.join(dir, 'evil.exe');
  writeFileSync(bad, Buffer.concat([BYTES.subarray(0, -1), Buffer.from('!')]));

  it('accepts only the file the signed offer describes', async () => {
    expect(await checkInstaller(good, offer(), 'windows-x64')).toEqual({ ok: true });
    expect(await checkInstaller(bad, offer(), 'windows-x64')).toEqual({ ok: false, reason: 'checksum' });
    expect(
      await checkInstaller(good, offer({ files: [{ ...offer().files[0]!, size: 1 }] }), 'windows-x64'),
    ).toEqual({
      ok: false,
      reason: 'size',
    });
    expect(await checkInstaller(good, offer(), 'linux-x64')).toEqual({ ok: false, reason: 'no_installer' });
    expect(await checkInstaller(path.join(dir, 'missing.exe'), offer(), 'windows-x64')).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('validates the update channel from the renderer', () => {
    expect(sanitizeLicenseParams('license.checkUpdate', {})).toEqual({});
    expect(sanitizeLicenseParams('license.checkUpdate', { channel: 'beta' })).toEqual({ channel: 'beta' });
    expect(sanitizeLicenseParams('license.checkUpdate', { channel: 'nightly' })).toBeNull();
  });
});

describe('update status on Home', () => {
  it('says up to date', async () => {
    installBridge(licenseBridge());
    render(<UpdateStatus />);
    expect(await screen.findByText(/เป็นรุ่นล่าสุดแล้ว/)).toBeInTheDocument();
  });

  it('shows a verified offer, opens the download page and starts the checked install', async () => {
    const license = licenseBridge();
    license.checkUpdate.mockResolvedValue(
      ok({ update_available: true, current_version: '0.1.0', latest: offer({ mandatory: true }) }),
    );
    const bridge = installBridge(license);
    render(<UpdateStatus />);
    expect(await screen.findByTestId('update-available')).toHaveTextContent('v0.2.0');
    expect(screen.getByTestId('update-mandatory')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('update-open-download'));
    expect(bridge.shell.openExternal).toHaveBeenCalledWith('https://biotensor.tech/download/');
    await userEvent.click(screen.getByTestId('update-install'));
    expect(license.installDownloadedUpdate).toHaveBeenCalled();
  });

  it('explains a wrong file and a rejected or unreachable offer', async () => {
    const license = licenseBridge();
    license.checkUpdate.mockResolvedValue(
      ok({ update_available: true, current_version: '0.1.0', latest: offer() }),
    );
    license.installDownloadedUpdate.mockResolvedValue({
      ok: false,
      error: { code: 'BT-ENG-1007', message: 'x' },
    });
    installBridge(license);
    render(<UpdateStatus />);
    await userEvent.click(await screen.findByTestId('update-install'));
    expect(await screen.findByTestId('update-install-error')).toHaveTextContent('checksum');
  });

  it('ignores an offer that failed signature verification', async () => {
    const license = licenseBridge();
    license.checkUpdate.mockResolvedValue({ ok: false, error: { code: 'BT-ENG-1005', message: 'x' } });
    installBridge(license);
    render(<UpdateStatus />);
    expect(await screen.findByText(/ไม่ผ่านการตรวจลายเซ็น/)).toBeInTheDocument();
    expect(screen.queryByTestId('update-install')).toBeNull();
  });

  it('offline is not an error the user has to act on', async () => {
    const license = licenseBridge();
    license.checkUpdate.mockResolvedValue({ ok: false, error: { code: 'BT-ENG-1001', message: 'x' } });
    installBridge(license);
    render(<UpdateStatus />);
    expect(await screen.findByText(/ตรวจอัปเดตไม่ได้ตอนนี้/)).toBeInTheDocument();
  });
});
