import { vi } from 'vitest';
import type {
  AppInfo,
  CreateProjectRequest,
  ForgeBridge,
  ForgeResult,
  LicenseBridge,
  LicenseStatus,
  LicenseSummary,
  OpenProjectInfo,
  ProjectBridge,
  ProjectSummary,
  ProjectSettings,
  ProjectUpdate,
  RecentProject,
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

export const SAMPLE_LOCATION = 'C:\\Users\\sample\\Documents\\BIOTENSOR Projects';

export const SAMPLE_PROJECT_PATH = `${SAMPLE_LOCATION}\\Shrimp HP (ตัวอย่าง)`;

export function openProject(overrides: Partial<OpenProjectInfo> = {}): OpenProjectInfo {
  return {
    id: '7a3c2f4e-0000-4000-8000-000000000001',
    name: 'Shrimp HP (ตัวอย่าง)',
    task: 'detection',
    path: SAMPLE_PROJECT_PATH,
    created_at: '2026-12-13T08:00:00Z',
    updated_at: '2026-12-13T08:00:00Z',
    schema_version: 1,
    created_with_app_version: '0.1.0',
    read_only: false,
    read_only_reason: null,
    task_included: true,
    ...overrides,
  };
}

export function projectSettings(overrides: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    ...openProject(),
    images: 0,
    annotations: 0,
    classes: 0,
    training_runs: 0,
    models: 0,
    size_bytes: 151552,
    size_files: 3,
    size_complete: true,
    task_locked: false,
    ...overrides,
  };
}

export function projectBridge() {
  const saved: ProjectUpdate = {};
  return {
    defaultLocation: vi.fn(async () => ok(SAMPLE_LOCATION)),
    chooseLocation: vi.fn(async (): Promise<string | null> => 'D:\\Sample Data'),
    create: vi.fn(async (req: CreateProjectRequest) =>
      ok<ProjectSummary>({
        id: '7a3c2f4e-0000-4000-8000-000000000001',
        name: req.name.trim(),
        task: req.task,
        path: `${req.location}\\${req.name.trim()}`,
        created_at: '2026-12-13T08:00:00Z',
        schema_version: 1,
      }),
    ),
    chooseProject: vi.fn(async (): Promise<string | null> => SAMPLE_PROJECT_PATH),
    open: vi.fn(async (folder: string) => ok<OpenProjectInfo>(openProject({ path: folder }))),
    close: vi.fn(async () => ok({ open: false as const })),
    current: vi.fn(async () => ok<OpenProjectInfo | null>(null)),
    recent: vi.fn(async () => ok<{ projects: RecentProject[] }>({ projects: [] })),
    forgetRecent: vi.fn(async () => ok({ removed: true })),
    // Like the engine: a saved change shows in later reads
    settings: vi.fn(async () => ok<ProjectSettings>(projectSettings({ ...saved }))),
    update: vi.fn(async (changes: ProjectUpdate) => {
      Object.assign(saved, changes);
      return ok<OpenProjectInfo>(openProject({ ...saved }));
    }),
  } satisfies ProjectBridge;
}

export function installBridge(
  license: LicenseBridge = licenseBridge(),
  getInfo: () => Promise<AppInfo> = async () => appInfo,
  project: ProjectBridge = projectBridge(),
): ForgeBridge {
  const bridge: ForgeBridge = {
    app: { getInfo: vi.fn(getInfo) },
    shell: { openExternal: vi.fn(async () => true), rendererReady: vi.fn() },
    license,
    project,
  };
  Object.defineProperty(window, 'forge', { value: bridge, configurable: true });
  return bridge;
}

export function removeBridge(): void {
  Object.defineProperty(window, 'forge', { value: undefined, configurable: true });
}
