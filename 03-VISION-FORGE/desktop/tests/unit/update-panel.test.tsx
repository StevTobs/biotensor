/** BT-06.03.10–12: the Settings "Updates" panel. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '../../shared/ipc';
import { UpdatePanel } from '../../renderer/src/settings/UpdatePanel';
import { UPDATE_IDLE, installBridge, removeBridge, updateBridge } from '../helpers/bridge';

const release = (version: string) => ({
  version,
  releasedAt: '2026-12-20T03:00:00Z',
  notes: { th: `บันทึกรุ่น ${version}`, en: `Notes ${version}` },
  size: 170 * 1024 * 1024,
});

function setup(status: Partial<UpdateStatus>) {
  const bridge = updateBridge({ ...UPDATE_IDLE, ...status });
  installBridge(undefined, undefined, undefined, undefined, bridge);
  render(<UpdatePanel />);
  return bridge;
}

afterEach(() => {
  removeBridge();
  vi.restoreAllMocks();
});

describe('UpdatePanel', () => {
  it('says when this build has no update source', async () => {
    setup({ configured: false });
    expect(await screen.findByTestId('update-not-configured')).toBeInTheDocument();
    expect(screen.queryByTestId('update-check')).toBeNull();
    expect(screen.queryByTestId('update-error')).toBeNull();
  });

  it('checks for updates on request', async () => {
    const bridge = setup({ phase: 'up-to-date', lastChecked: '2026-12-16T01:00:00Z' });
    expect(await screen.findByTestId('update-up-to-date')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('update-check'));
    expect(bridge.check).toHaveBeenCalled();
  });

  it('shows a newer version with notes and size, and downloads it', async () => {
    const bridge = setup({ latest: release('0.2.0') });
    expect(await screen.findByTestId('update-available')).toHaveTextContent('0.2.0');
    expect(screen.getByTestId('update-available')).toHaveTextContent('บันทึกรุ่น 0.2.0');
    expect(screen.getByTestId('update-available')).toHaveTextContent('170 MB');
    await userEvent.click(screen.getByTestId('update-download'));
    expect(bridge.download).toHaveBeenCalledWith('update');
  });

  it('shows download progress and can cancel', async () => {
    const bridge = setup({
      latest: release('0.2.0'),
      phase: 'downloading',
      target: 'update',
      progress: { done: 50 * 1024 * 1024, total: 170 * 1024 * 1024 },
    });
    expect(await screen.findByTestId('update-progress')).toHaveTextContent('50 MB / 170 MB');
    await userEvent.click(screen.getByTestId('update-cancel'));
    expect(bridge.cancel).toHaveBeenCalled();
  });

  it('installs only after the user confirms (running work would stop)', async () => {
    const bridge = setup({ latest: release('0.2.0'), phase: 'ready', target: 'update' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await userEvent.click(await screen.findByTestId('update-install'));
    expect(bridge.install).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('update-install'));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(bridge.install).toHaveBeenCalledTimes(1);
  });

  it('offers a rollback to the previous signed version', async () => {
    const bridge = setup({ phase: 'up-to-date', rollback: release('0.1.0') });
    expect(await screen.findByTestId('update-rollback')).toHaveTextContent('0.1.0');
    await userEvent.click(screen.getByTestId('update-rollback-download'));
    expect(bridge.download).toHaveBeenCalledWith('rollback');
  });

  it('reports the result of the last install and errors in plain words', async () => {
    setup({
      lastInstall: { kind: 'update', from: '0.1.0', to: '0.2.0', ok: false },
      error: { code: 'BT-UPD-0104', message: 'signature' },
      phase: 'error',
    });
    expect(await screen.findByTestId('update-last-install')).toHaveTextContent('ไม่สำเร็จ');
    expect(screen.getByTestId('update-error')).toHaveTextContent('ลายเซ็น');
    expect(screen.getByTestId('update-error')).toHaveTextContent('BT-UPD-0104');
  });
});
