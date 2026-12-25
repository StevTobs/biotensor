import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LicenseStatus } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { CAPABILITY_GROUPS, WORKFLOW_NODES_KEY } from '../../renderer/src/license/capabilities';
import { LINKS, expiryText } from '../../renderer/src/license/messages';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { HomeView } from '../../renderer/src/views/HomeView';
import { ACTIVE_LITE, appInfo, installBridge, licenseBridge, removeBridge, status } from '../helpers/bridge';

const CATALOG = path.resolve(
  __dirname,
  '../../../../02-LICENSE-MANAGER/server/src/bt_license_server/catalog/entitlements.v1.json',
);

function ctx(
  s: LicenseStatus | null,
  engineError: LicenseContextValue['engineError'] = null,
): LicenseContextValue {
  return { status: s, engineError, loading: false, refresh: async () => null, apply: () => undefined };
}

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

afterEach(() => {
  removeBridge();
});

describe('capability list', () => {
  it('uses only feature keys that exist in the BT-03 catalog', () => {
    const catalog = JSON.parse(readFileSync(CATALOG, 'utf8')) as { features: Record<string, unknown> };
    const known = Object.keys(catalog.features).filter((k) => k.startsWith('forge.'));
    for (const g of CAPABILITY_GROUPS) for (const i of g.items) expect(known).toContain(i.key);
    expect(known).toContain(WORKFLOW_NODES_KEY);
  });
});

describe('HomeView', () => {
  it('shows what the licence includes from the SDK results only', () => {
    render(<HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />);
    const box = screen.getByTestId('home-license');
    const item = (key: string) => box.querySelector(`[data-key="${key}"]`);
    expect(item('forge.export.tensorrt')).toHaveAttribute('data-included', 'false'); // false in features
    expect(item('forge.task.detection')).toHaveAttribute('data-included', 'false'); // missing key = not included
    expect(screen.getByTestId('home-workflow-nodes')).toHaveTextContent('สูงสุด 2 AI Node');
    expect(screen.getByTestId('home-license-state')).toHaveTextContent('ใช้งานได้');
  });

  it('an Education licence shows the not-for-commercial-use notice; other editions do not', () => {
    const { unmount } = render(
      <HomeView license={ctx({ ...ACTIVE_LITE, edition: 'education' })} info={appInfo} />,
    );
    expect(screen.getByTestId('home-license')).toHaveTextContent('Vision Forge Education');
    expect(screen.getByTestId('home-license-education')).toHaveTextContent('ห้ามใช้เชิงพาณิชย์');
    unmount();
    render(<HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />);
    expect(screen.queryByTestId('home-license-education')).not.toBeInTheDocument();
  });

  it('a custom entitlement shows without depending on the edition name', () => {
    const custom = status({
      state: 'active',
      usable: true,
      edition: 'lite',
      features: { 'forge.export.hailo': true, 'forge.workflow.enabled': true },
      limits: { [WORKFLOW_NODES_KEY]: -1 },
    });
    render(<HomeView license={ctx(custom)} info={appInfo} />);
    const box = screen.getByTestId('home-license');
    expect(box.querySelector('[data-key="forge.export.hailo"]')).toHaveAttribute('data-included', 'true');
    expect(screen.getByTestId('home-workflow-nodes')).toHaveTextContent('AI Node ไม่จำกัด');
  });

  it('create and open project are available (BT-04.01.04–05); recent projects list is shown', async () => {
    installBridge();
    render(
      <ProjectProvider>
        <HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />
      </ProjectProvider>,
    );
    expect(screen.getByRole('button', { name: 'สร้าง Project ใหม่' })).toBeEnabled();
    expect(await screen.findByRole('button', { name: 'เปิด Project' })).toBeEnabled();
    expect(screen.getByTestId('home-recent-empty')).toHaveTextContent('ยังไม่มี Project');
    expect(screen.getByTestId('home-jobs')).toHaveTextContent('งานเบื้องหลัง');
  });

  it('pipeline links to every step in order', () => {
    render(<HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />);
    const steps = within(screen.getByRole('list', { name: 'ขั้นตอนการทำงาน' }));
    const links = steps.getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '#/dataset',
      '#/annotation',
      '#/training',
      '#/evaluation',
      '#/workflow',
      '#/export',
    ]);
  });

  it('warns when the licence ends within 14 days', () => {
    render(<HomeView license={ctx({ ...ACTIVE_LITE, license_expires_at: day(5) })} info={appInfo} />);
    expect(screen.getByTestId('home-expiry-warning')).toHaveTextContent(/อีก [56] วัน/);
  });

  it('no warning far from expiry, and lifetime licences say so', () => {
    const { unmount } = render(
      <HomeView license={ctx({ ...ACTIVE_LITE, license_expires_at: day(60) })} info={appInfo} />,
    );
    expect(screen.queryByTestId('home-expiry-warning')).not.toBeInTheDocument();
    unmount();
    render(<HomeView license={ctx({ ...ACTIVE_LITE, license_expires_at: null })} info={appInfo} />);
    expect(screen.getByTestId('home-license-expiry')).toHaveTextContent('ไม่มีวันหมดอายุ');
  });

  it('read-only (expired) explains that new projects cannot be created', () => {
    render(
      <HomeView
        license={ctx(status({ state: 'expired', read_only: true, edition: 'professional' }))}
        info={appInfo}
      />,
    );
    expect(screen.getByText(/สร้าง Project ใหม่ไม่ได้/)).toBeInTheDocument();
    expect(screen.queryByTestId('home-expiry-warning')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-workflow-nodes')).toHaveTextContent('ใช้ไม่ได้');
  });

  it('offers contact sales when something is not included', async () => {
    const bridge = installBridge(licenseBridge(ACTIVE_LITE));
    render(<HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />);
    await userEvent.click(screen.getByRole('button', { name: /ติดต่อฝ่ายขาย/ }));
    expect(bridge.shell.openExternal).toHaveBeenCalledWith(LINKS.contactSales);
  });

  it('engine state and version are shown honestly', () => {
    const { unmount } = render(
      <HomeView license={ctx(null, { code: 'BT-ENG-0001', message: '' })} info={null} />,
    );
    expect(screen.getByTestId('home-engine')).toHaveTextContent('ไม่ตอบสนอง');
    unmount();
    render(<HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />);
    expect(screen.getByTestId('home-engine')).toHaveTextContent('เชื่อมต่อแล้ว');
    expect(screen.getByText('v0.1.0')).toBeInTheDocument();
  });
});

describe('L-3 licence end date as issued by the License Server', () => {
  const NOW = new Date('2026-12-26T09:00:00Z');
  const base = { ...ACTIVE_LITE };

  it('shows the date and the days left of a 7-day trial (nothing worked out locally)', () => {
    const st = { ...base, license_expires_at: '2027-01-02T09:00:00Z' };
    expect(expiryText(st, NOW)).toMatch(/^License หมดอายุ .+ \(อีก 7 วัน\)$/);
  });

  it('the last day says today; an end date in the past or the expired state says expired', () => {
    expect(expiryText({ ...base, license_expires_at: '2026-12-26T20:00:00Z' }, NOW)).toContain('(วันนี้)');
    expect(expiryText({ ...base, license_expires_at: '2026-12-20T09:00:00Z' }, NOW)).toMatch(
      /^License หมดอายุแล้วเมื่อ /,
    );
    const expired = status({
      state: 'expired',
      usable: false,
      read_only: true,
      license_expires_at: '2026-12-20T09:00:00Z',
    });
    expect(expiryText(expired, NOW)).toMatch(/^License หมดอายุแล้วเมื่อ /);
  });

  it('offline: the lease on this computer still gives the date, and how long it can be used offline', () => {
    const grace = status({
      state: 'grace',
      usable: true,
      edition: 'lite',
      license_expires_at: '2027-01-02T09:00:00Z',
      expires_at: '2026-12-29T09:00:00Z',
    });
    expect(expiryText(grace, NOW)).toContain('(อีก 7 วัน)');
    render(<HomeView license={ctx(grace)} info={appInfo} />);
    expect(screen.getByTestId('home-license-expiry')).toHaveTextContent('ใช้งานออฟไลน์ได้ถึง');
  });

  it('no lease on this computer: the date is not known, never "does not expire"', () => {
    for (const state of ['not_activated', 'invalid', 'revoked', 'device_changed'] as const) {
      const st = status({ state, usable: false, license_expires_at: null });
      expect(expiryText(st, NOW)).toContain('ยังไม่มีวันหมดอายุจาก License Server');
      expect(expiryText(st, NOW)).not.toContain('ไม่มีวันหมดอายุ ');
    }
    expect(expiryText({ ...base, license_expires_at: 'not a date' }, NOW)).toContain('ยังไม่มีวันหมดอายุ');
    expect(expiryText({ ...base, license_expires_at: null }, NOW)).toBe('License ไม่มีวันหมดอายุ');
  });
});
