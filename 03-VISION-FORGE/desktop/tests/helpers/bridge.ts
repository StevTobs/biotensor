import { vi } from 'vitest';
import type {
  AppInfo,
  ForgeBridge,
  ForgeResult,
  LicenseBridge,
  LicenseStatus,
  LicenseSummary,
} from '../../shared/ipc';

export const appInfo: AppInfo = {
  name: 'BIOTENSOR Vision Forge',
  version: '0.1.0',
  electron: '45',
  chrome: '140',
  platform: 'win32',
  arch: 'x64',
  development: false,
};

/** Sample statuses (test data only). */
export function status(overrides: Partial<LicenseStatus> = {}): LicenseStatus {
  return {
    configured: true,
    state: 'not_activated',
    usable: false,
    read_only: false,
    edition: null,
    features: {},
    limits: {},
    refresh_after: null,
    expires_at: null,
    license_expires_at: null,
    reason: null,
    signed_in: false,
    ...overrides,
  };
}

export const ACTIVE_LITE = status({
  state: 'active',
  usable: true,
  edition: 'lite',
  features: { 'forge.workflow.enabled': true, 'forge.export.tensorrt': false },
  limits: { 'forge.workflow.max_ai_nodes': 2 },
  refresh_after: '2027-01-12T00:00:00+00:00',
  expires_at: '2027-01-26T00:00:00+00:00',
  license_expires_at: '2027-03-13T00:00:00+00:00',
});

export const SAMPLE_LICENSE: LicenseSummary = {
  license_id: '11111111-2222-4333-8444-555555555555',
  product: 'vision-forge',
  edition: 'professional',
  term: 'annual',
  status: 'active',
  seats: 2,
  seats_used: 0,
  starts_at: '2026-12-01T00:00:00+00:00',
  expires_at: '2027-12-01T00:00:00+00:00',
  organization: 'ตัวอย่าง บริษัท เอ (Sample)',
};

export const ok = <T>(value: T): ForgeResult<T> => ({ ok: true, value });
export const fail = <T>(code: string, extra: { used?: number; allowed?: number } = {}): ForgeResult<T> => ({
  ok: false,
  error: { code, message: code, ...extra },
});

export function licenseBridge(initial: LicenseStatus = status()) {
  return {
    status: vi.fn(async () => ok(initial)),
    refresh: vi.fn(async () => ok(initial)),
    signIn: vi.fn(async () => ok({ licenses: [SAMPLE_LICENSE] })),
    licenses: vi.fn(async () => ok({ licenses: [SAMPLE_LICENSE] })),
    signOut: vi.fn(async () => ok({ signed_in: false as const })),
    activate: vi.fn(async () => ok(ACTIVE_LITE)),
    startTrial: vi.fn(async () => ok(ACTIVE_LITE)),
    deactivate: vi.fn(async () => ok(status())),
    checkWorkflow: vi.fn(async () => ok({ ok: true as const, used: 2, allowed: 2 })),
  } satisfies LicenseBridge;
}

export function installBridge(
  license: LicenseBridge = licenseBridge(),
  getInfo: () => Promise<AppInfo> = async () => appInfo,
): ForgeBridge {
  const bridge: ForgeBridge = {
    app: { getInfo: vi.fn(getInfo) },
    shell: { openExternal: vi.fn(async () => true), rendererReady: vi.fn() },
    license,
  };
  Object.defineProperty(window, 'forge', { value: bridge, configurable: true });
  return bridge;
}

export function removeBridge(): void {
  Object.defineProperty(window, 'forge', { value: undefined, configurable: true });
}
