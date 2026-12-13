import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppInfo, ForgeBridge } from '../../shared/ipc';
import { ROUTES } from '../../renderer/src/routes';
import { AppShell } from '../../renderer/src/shell/AppShell';

const info: AppInfo = {
  name: 'BIOTENSOR Vision Forge',
  version: '0.1.0',
  electron: '45',
  chrome: '140',
  platform: 'win32',
  arch: 'x64',
  development: false,
};

function installBridge(getInfo: () => Promise<AppInfo>): ForgeBridge {
  const bridge: ForgeBridge = {
    app: { getInfo: vi.fn(getInfo) },
    shell: { openExternal: vi.fn(async () => false), rendererReady: vi.fn() },
  };
  Object.defineProperty(window, 'forge', { value: bridge, configurable: true });
  return bridge;
}

afterEach(() => {
  Object.defineProperty(window, 'forge', { value: undefined, configurable: true });
});

describe('AppShell', () => {
  it('shows every area in the navigation and starts on home', () => {
    render(<AppShell />);
    const nav = screen.getByRole('navigation', { name: 'เมนูหลัก' });
    for (const r of ROUTES) expect(within(nav).getByRole('link', { name: r.label })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'หน้าหลัก' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('หน้าหลัก');
  });

  it('navigates by hash, marks the current link and moves focus to the content', async () => {
    render(<AppShell />);
    await userEvent.click(screen.getByRole('link', { name: 'Dataset' }));
    await act(async () => window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Dataset');
    expect(screen.getByRole('link', { name: 'Dataset' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'หน้าหลัก' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(document.title).toBe('Dataset · BIOTENSOR Vision Forge');
  });

  it('says honestly that an area is not ready and names its step', () => {
    window.location.hash = '#/training';
    render(<AppShell />);
    expect(screen.getByText(/ยังไม่พร้อมใช้งาน · BT-04\.05/)).toBeInTheDocument();
  });

  it('reports engine and licence as not connected (no invented state)', () => {
    render(<AppShell />);
    expect(screen.getByTestId('status-engine')).toHaveTextContent('ยังไม่เชื่อมต่อ');
    expect(screen.getByTestId('status-license')).toHaveTextContent('ยังไม่ได้ตรวจสอบ');
  });

  it('shows the version from the main process', async () => {
    installBridge(async () => info);
    render(<AppShell />);
    expect(await screen.findByText('v0.1.0')).toBeInTheDocument();
    expect(screen.queryByText('Development')).not.toBeInTheDocument();
  });

  it('marks development builds', async () => {
    installBridge(async () => ({ ...info, development: true }));
    render(<AppShell />);
    expect(await screen.findByText('Development')).toBeInTheDocument();
  });

  it('keeps working when the bridge call fails or is missing', async () => {
    installBridge(async () => {
      throw new Error('ipc down');
    });
    render(<AppShell />);
    await act(async () => {});
    expect(screen.getByTestId('status-version')).toHaveTextContent('');
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });
});
