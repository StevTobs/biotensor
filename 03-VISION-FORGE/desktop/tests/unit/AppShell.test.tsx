import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppInfo } from '../../shared/ipc';
import { appInfo, installBridge, licenseBridge, removeBridge } from '../helpers/bridge';
import { ROUTES, findRoute } from '../../renderer/src/routes';
import { PlaceholderView } from '../../renderer/src/views/PlaceholderView';
import { AppShell } from '../../renderer/src/shell/AppShell';

const info: AppInfo = appInfo;

function installInfo(getInfo: () => Promise<AppInfo>): void {
  installBridge(licenseBridge(), getInfo);
}

afterEach(() => {
  removeBridge();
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
    // Every page of the menu is built now (BT-04.07 was the last); the placeholder still names its step.
    render(<PlaceholderView route={findRoute('workflow')} />);
    expect(screen.getByText(/ยังไม่พร้อมใช้งาน · BT-04\.07/)).toBeInTheDocument();
  });

  it('asks to open a project before the dataset and training pages', () => {
    for (const page of ['dataset', 'annotation', 'training', 'evaluation', 'workflow', 'export']) {
      window.location.hash = `#/${page}`;
      const { unmount } = render(<AppShell />);
      expect(screen.getByTestId('work-no-project')).toBeInTheDocument();
      unmount();
    }
  });

  it('reports engine and licence as not connected (no invented state)', () => {
    render(<AppShell />);
    expect(screen.getByTestId('status-engine')).toHaveTextContent('ยังไม่เชื่อมต่อ');
    expect(screen.getByTestId('status-license')).toHaveTextContent('ยังไม่ได้ตรวจสอบ');
  });

  it('shows the version from the main process', async () => {
    installInfo(async () => info);
    render(<AppShell />);
    await waitFor(() => {
      expect(screen.getByTestId('status-version')).toHaveTextContent('v0.1.0');
    });
    expect(screen.queryByText('Development')).not.toBeInTheDocument();
  });

  it('marks development builds', async () => {
    installInfo(async () => ({ ...info, development: true }));
    render(<AppShell />);
    expect(await screen.findByText('Development')).toBeInTheDocument();
  });

  it('keeps working when the bridge call fails or is missing', async () => {
    installInfo(async () => {
      throw new Error('ipc down');
    });
    render(<AppShell />);
    await act(async () => {});
    expect(screen.getByTestId('status-version')).toHaveTextContent('');
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });
});
