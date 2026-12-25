import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LicenseState } from '../../shared/ipc';
import { App } from '../../renderer/src/App';
import { can, limitOf } from '../../renderer/src/license/LicenseContext';
import { LINKS, daysUntil, errorMessage, stateMessage } from '../../renderer/src/license/messages';
import {
  ACTIVE_LITE,
  SAMPLE_LICENSE,
  fail,
  installBridge,
  licenseBridge,
  ok,
  removeBridge,
  status,
} from '../helpers/bridge';

beforeEach(() => {
  window.location.hash = '';
  // jsdom may not implement <dialog> methods
  const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  proto.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  removeBridge();
});

async function renderApp() {
  render(<App />);
  await waitFor(() => {
    expect(screen.queryByTestId('license-checking')).not.toBeInTheDocument();
  });
  await act(async () => {});
}

// ---------------------------------------------------------------- messages

describe('licence messages', () => {
  const states: LicenseState[] = [
    'not_activated',
    'active',
    'grace',
    'expired',
    'revoked',
    'invalid',
    'clock_suspect',
    'device_changed',
  ];

  it('has a message for every state', () => {
    for (const state of states) {
      const m = stateMessage(status({ state }));
      expect(m.title.length).toBeGreaterThan(5);
      expect(m.short.length).toBeGreaterThan(2);
    }
  });

  it('tells how many days are left to connect in grace', () => {
    const now = new Date('2027-01-20T00:00:00Z');
    const m = stateMessage(status({ state: 'grace', usable: true, expires_at: '2027-01-26T00:00:00Z' }), now);
    expect(m.body).toContain('6 วัน');
    expect(daysUntil('2027-01-10T00:00:00Z', now)).toBe(0);
    expect(daysUntil('garbage', now)).toBeNull();
  });

  it('B-18: an unreadable licence file says activation replaces it only on success', () => {
    const m = stateMessage(
      status({ state: 'invalid', reason: 'store_unreadable: licence store is damaged; activate again' }),
    );
    expect(m.title).toContain('อ่านไฟล์สิทธิ์ใช้งานบนเครื่องนี้ไม่ได้');
    expect(m.body).toContain('เมื่อเปิดใช้งานสำเร็จเท่านั้น');
    // a lease that fails its signature check keeps the original message
    expect(stateMessage(status({ state: 'invalid', reason: 'signature does not verify' })).title).toContain(
      'เสียหายหรือถูกแก้ไข',
    );
  });

  it('explains a build without a pinned key', () => {
    expect(stateMessage(status({ configured: false })).title).toContain('ยังไม่ได้ตั้งค่า');
  });

  it('maps server and engine codes to Thai text, unknown codes keep the code', () => {
    expect(errorMessage({ code: 'BT-LIC-1402', message: '' })).toBe('อีเมลหรือรหัสผ่านไม่ถูกต้อง');
    expect(errorMessage({ code: 'BT-LIC-4409', message: '' })).toContain('ครบแล้ว');
    expect(errorMessage({ code: 'BT-ENG-1001', message: '' })).toContain('ยังใช้ได้');
    expect(errorMessage({ code: 'BT-ENG-1003', message: '', used: 3, allowed: 2 })).toContain('3 ตัว');
    expect(errorMessage({ code: 'BT-LIC-9999', message: '' })).toContain('BT-LIC-9999');
  });

  it('feature checks read the SDK results only', () => {
    expect(can(ACTIVE_LITE, 'forge.workflow.enabled')).toBe(true);
    expect(can(ACTIVE_LITE, 'forge.export.tensorrt')).toBe(false);
    expect(can(ACTIVE_LITE, 'forge.unknown')).toBe(false);
    expect(limitOf(ACTIVE_LITE, 'forge.workflow.max_ai_nodes')).toBe(2);
    expect(limitOf(status(), 'forge.workflow.max_ai_nodes')).toBe(0);
    expect(can(null, 'forge.workflow.enabled')).toBe(false);
  });
});

// ---------------------------------------------------------------- gate

describe('licence gate', () => {
  it('opens the application when the licence is usable', async () => {
    installBridge(licenseBridge(ACTIVE_LITE));
    await renderApp();
    expect(screen.getByRole('navigation', { name: 'เมนูหลัก' })).toBeInTheDocument();
    expect(screen.getByTestId('status-license')).toHaveTextContent('Lite · ใช้งานได้');
    expect(screen.getByTestId('status-engine')).toHaveTextContent('เชื่อมต่อแล้ว');
    expect(screen.queryByTestId('license-banner')).not.toBeInTheDocument();
  });

  it('keeps the app open with a banner in grace', async () => {
    installBridge(licenseBridge({ ...ACTIVE_LITE, state: 'grace' }));
    await renderApp();
    expect(screen.getByTestId('license-banner')).toHaveTextContent('ถึงรอบตรวจสอบสิทธิ์แล้ว');
  });

  it('expired licence opens read-only with renew and contact sales', async () => {
    const bridge = installBridge(
      licenseBridge(status({ state: 'expired', read_only: true, edition: 'professional' })),
    );
    await renderApp();
    const banner = screen.getByTestId('license-banner');
    expect(banner).toHaveTextContent('อ่านอย่างเดียว');
    await userEvent.click(within(banner).getByRole('button', { name: 'ต่ออายุ / ติดต่อฝ่ายขาย' }));
    expect(bridge.shell.openExternal).toHaveBeenCalledWith(LINKS.contactSales);
  });

  it.each([
    ['revoked', 'ถูกระงับ'],
    ['invalid', 'เสียหาย'],
  ] as const)('%s licence shows its message and the sign-in form', async (state, text) => {
    installBridge(licenseBridge(status({ state })));
    await renderApp();
    expect(screen.getByTestId('activation-screen')).toHaveAttribute('data-state', state);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(text);
    expect(screen.getByLabelText('อีเมล')).toBeInTheDocument();
  });

  it.each(['clock_suspect', 'device_changed'] as const)(
    '%s asks to check again online instead of signing in',
    async (state) => {
      const lic = licenseBridge(status({ state }));
      installBridge(lic);
      await renderApp();
      expect(screen.queryByLabelText('อีเมล')).not.toBeInTheDocument();
      lic.refresh.mockResolvedValueOnce(ok(ACTIVE_LITE));
      await userEvent.click(screen.getByRole('button', { name: 'ตรวจสอบอีกครั้ง' }));
      expect(await screen.findByRole('navigation', { name: 'เมนูหลัก' })).toBeInTheDocument();
    },
  );

  it('build without pinned key cannot sign in', async () => {
    installBridge(licenseBridge(status({ configured: false })));
    await renderApp();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('ยังไม่ได้ตั้งค่า');
    expect(screen.queryByLabelText('อีเมล')).not.toBeInTheDocument();
  });

  it('engine not answering shows a retry that recovers', async () => {
    const lic = licenseBridge();
    lic.status.mockResolvedValueOnce(fail('BT-ENG-0001'));
    installBridge(lic);
    await renderApp();
    expect(screen.getByTestId('engine-problem')).toHaveTextContent('เริ่ม AI Engine ไม่สำเร็จ');
    lic.status.mockResolvedValueOnce(ok(ACTIVE_LITE));
    lic.refresh.mockResolvedValueOnce(ok(ACTIVE_LITE));
    await userEvent.click(screen.getByRole('button', { name: 'ลองอีกครั้ง' }));
    expect(await screen.findByRole('navigation', { name: 'เมนูหลัก' })).toBeInTheDocument();
  });

  it('a failed background refresh (offline) keeps the local status', async () => {
    const lic = licenseBridge(ACTIVE_LITE);
    lic.refresh.mockResolvedValueOnce(fail('BT-ENG-1001'));
    installBridge(lic);
    await renderApp();
    expect(screen.getByRole('navigation', { name: 'เมนูหลัก' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------- sign in and activation

describe('sign in and activation', () => {
  async function signIn(lic = licenseBridge()) {
    installBridge(lic);
    await renderApp();
    await userEvent.type(screen.getByLabelText('อีเมล'), ' owner@example.com ');
    await userEvent.type(screen.getByLabelText('รหัสผ่าน'), 'Sample-Password-1');
    await userEvent.click(screen.getByRole('button', { name: 'เข้าสู่ระบบ' }));
    await act(async () => {});
    return lic;
  }

  it('signs in, lists licences and activates the chosen one', async () => {
    const lic = await signIn();
    expect(lic.signIn).toHaveBeenCalledWith('owner@example.com', 'Sample-Password-1');
    const option = screen.getByRole('radio', { name: /Vision Forge Professional/ });
    expect(option).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'เปิดใช้งานบนเครื่องนี้' }));
    expect(lic.activate).toHaveBeenCalledWith(SAMPLE_LICENSE.license_id);
    expect(await screen.findByRole('navigation', { name: 'เมนูหลัก' })).toBeInTheDocument();
  });

  it('wrong password shows the message and clears the password field', async () => {
    const lic = licenseBridge();
    lic.signIn.mockResolvedValueOnce(fail('BT-LIC-1402'));
    await signIn(lic);
    expect(screen.getByTestId('activation-error')).toHaveTextContent('อีเมลหรือรหัสผ่านไม่ถูกต้อง');
    expect(screen.getByLabelText('รหัสผ่าน')).toHaveValue('');
  });

  it('offers the Lite trial when the account has no licence', async () => {
    const lic = licenseBridge();
    lic.signIn.mockResolvedValueOnce(ok({ licenses: [] }));
    await signIn(lic);
    expect(screen.getByTestId('no-licenses')).toBeInTheDocument();
    // L-3: the trial length comes from the License Server; no day count is promised before activation
    expect(document.body.textContent).not.toMatch(/90|วัน\)|-day/);
    expect(document.body).toHaveTextContent('กำหนดโดย License Server');
    await userEvent.click(screen.getByRole('button', { name: /^เริ่มทดลองใช้ Vision Forge Lite$/ }));
    expect(lic.startTrial).toHaveBeenCalled();
    expect(await screen.findByRole('navigation', { name: 'เมนูหลัก' })).toBeInTheDocument();
  });

  it('licence details skip a missing organisation name', async () => {
    const lic = licenseBridge();
    lic.signIn.mockResolvedValueOnce(ok({ licenses: [{ ...SAMPLE_LICENSE, organization: null }] }));
    await signIn(lic);
    const caption = screen.getByText(/ใช้แล้ว 0\/2 เครื่อง/);
    expect(caption.textContent).toMatch(/^ใช้งานได้ · ใช้แล้ว 0\/2 เครื่อง · หมดอายุ /);
  });

  it('a licence that cannot be activated is shown but disabled', async () => {
    const lic = licenseBridge();
    lic.signIn.mockResolvedValueOnce(ok({ licenses: [{ ...SAMPLE_LICENSE, status: 'expired' }] }));
    await signIn(lic);
    expect(screen.getByRole('radio', { name: /Vision Forge Professional/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'เปิดใช้งานบนเครื่องนี้' })).toBeDisabled();
  });

  it.each([
    ['BT-LIC-4409', 'ครบแล้ว'],
    ['BT-LIC-4403', 'ใช้สิทธิ์ทดลองไปแล้ว'],
    ['BT-ENG-1001', 'เชื่อมต่อ License Server ไม่ได้'],
  ])('activation failure %s is explained', async (code, text) => {
    const lic = licenseBridge();
    lic.activate.mockResolvedValueOnce(fail(code));
    await signIn(lic);
    await userEvent.click(screen.getByRole('button', { name: 'เปิดใช้งานบนเครื่องนี้' }));
    expect(await screen.findByTestId('activation-error')).toHaveTextContent(text);
    expect(screen.getByTestId('activation-screen')).toBeInTheDocument();
  });

  it('expired sign-in session goes back to the sign-in form', async () => {
    const lic = licenseBridge();
    lic.activate.mockResolvedValueOnce(fail('BT-LIC-1401'));
    await signIn(lic);
    await userEvent.click(screen.getByRole('button', { name: 'เปิดใช้งานบนเครื่องนี้' }));
    expect(await screen.findByLabelText('อีเมล')).toBeInTheDocument();
  });

  it('register and forgot-password open the website', async () => {
    const bridge = installBridge(licenseBridge());
    await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'สมัครบัญชี' }));
    await userEvent.click(screen.getByRole('button', { name: 'ลืมรหัสผ่าน' }));
    expect(bridge.shell.openExternal).toHaveBeenNthCalledWith(1, LINKS.register);
    expect(bridge.shell.openExternal).toHaveBeenNthCalledWith(2, LINKS.forgot);
  });

  it('sign out returns to the sign-in form', async () => {
    const lic = await signIn();
    await userEvent.click(screen.getByRole('button', { name: 'ออกจากระบบ' }));
    expect(lic.signOut).toHaveBeenCalled();
    expect(await screen.findByLabelText('อีเมล')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------- settings: licence panel and device transfer

describe('licence panel', () => {
  it('shows the licence and moves the device after confirmation', async () => {
    window.location.hash = '#/settings';
    const lic = licenseBridge(ACTIVE_LITE);
    installBridge(lic);
    await renderApp();
    const panel = screen.getByTestId('license-panel');
    expect(within(panel).getByTestId('license-panel-nodes')).toHaveTextContent('สูงสุด 2 ตัว');
    await userEvent.click(within(panel).getByRole('button', { name: /ย้ายเครื่อง/ }));
    expect(lic.deactivate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'ยืนยันย้ายเครื่อง', hidden: true }));
    expect(lic.deactivate).toHaveBeenCalled();
    expect(await screen.findByTestId('activation-screen')).toBeInTheDocument();
  });

  it('device transfer while offline keeps the activation and explains', async () => {
    window.location.hash = '#/settings';
    const lic = licenseBridge(ACTIVE_LITE);
    lic.deactivate.mockResolvedValueOnce(fail('BT-ENG-1001'));
    installBridge(lic);
    await renderApp();
    await userEvent.click(screen.getByRole('button', { name: /ย้ายเครื่อง/ }));
    await userEvent.click(screen.getByRole('button', { name: 'ยืนยันย้ายเครื่อง', hidden: true }));
    expect(await screen.findByText(/เชื่อมต่อ License Server ไม่ได้/)).toBeInTheDocument();
    expect(screen.getByTestId('license-panel')).toBeInTheDocument();
  });

  it('unlimited nodes are shown as such', async () => {
    window.location.hash = '#/settings';
    installBridge(
      licenseBridge({
        ...ACTIVE_LITE,
        edition: 'professional',
        limits: { 'forge.workflow.max_ai_nodes': -1 },
      }),
    );
    await renderApp();
    expect(screen.getByTestId('license-panel-nodes')).toHaveTextContent('ไม่จำกัด');
    expect(screen.queryByTestId('license-panel-education')).not.toBeInTheDocument();
  });

  it('an Education licence says it is not for commercial use (display only)', async () => {
    window.location.hash = '#/settings';
    installBridge(
      licenseBridge({
        ...ACTIVE_LITE,
        edition: 'education',
        limits: { 'forge.workflow.max_ai_nodes': -1 },
      }),
    );
    await renderApp();
    expect(screen.getByTestId('license-panel')).toHaveTextContent('Vision Forge Education');
    expect(screen.getByTestId('license-panel-education')).toHaveTextContent('ห้ามใช้เชิงพาณิชย์');
  });
});

describe('refresh schedule', () => {
  it('checks again every 6 hours', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lic = licenseBridge(ACTIVE_LITE);
    installBridge(lic);
    await renderApp();
    const before = lic.refresh.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(6 * 60 * 60 * 1000);
    });
    expect(lic.refresh.mock.calls.length).toBe(before + 1);
    vi.useRealTimers();
  });
});
