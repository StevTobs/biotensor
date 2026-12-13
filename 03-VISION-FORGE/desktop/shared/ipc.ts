/**
 * IPC contract between the Electron main process and the renderer (BT-04.01.01, licensing BT-04.01.02).
 * The renderer never gets Node.js access: it can only call the functions listed in `ForgeBridge`,
 * exposed by the preload script through contextBridge. Main validates every message.
 */

export const IPC = {
  getAppInfo: 'forge:app:get-info',
  openExternal: 'forge:shell:open-external',
  rendererReady: 'forge:shell:renderer-ready',
  licenseCall: 'forge:license:call',
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  platform: string;
  arch: string;
  /** true when running from the development server (never in an installed build). */
  development: boolean;
}

export interface ForgeBridge {
  readonly app: {
    getInfo(): Promise<AppInfo>;
  };
  readonly shell: {
    /** Opens an allow-listed https URL in the system browser. Resolves false when refused. */
    openExternal(url: string): Promise<boolean>;
    /** Tells the main process the UI has rendered, so the splash screen can close. */
    rendererReady(): void;
  };
  readonly license: LicenseBridge;
}

// ---------------------------------------------------------------- licensing (BT-04.01.02)

/** States from the BT-03 Client SDK (bt_license_client.State). */
export type LicenseState =
  | 'not_activated'
  | 'active'
  | 'grace'
  | 'expired'
  | 'revoked'
  | 'invalid'
  | 'clock_suspect'
  | 'device_changed';

/**
 * Licence status computed by the engine host from the signed lease.
 * `features` / `limits` hold the results of the SDK's `status.has()` / `status.limit()`; a missing key means
 * not allowed (false / 0). `edition` is for display only: access decisions never use it.
 */
export interface LicenseStatus {
  configured: boolean;
  state: LicenseState;
  usable: boolean;
  read_only: boolean;
  edition: string | null;
  features: Record<string, boolean>;
  limits: Record<string, number>;
  refresh_after: string | null;
  expires_at: string | null;
  license_expires_at: string | null;
  reason: string | null;
  signed_in: boolean;
}

export interface LicenseSummary {
  license_id: string;
  product: string;
  edition: string;
  term: string | null;
  status: string;
  seats: number;
  seats_used: number;
  starts_at: string | null;
  expires_at: string | null;
  organization: string | null;
}

export interface WorkflowNode {
  kind: string;
}

export interface WorkflowCheck {
  ok: true;
  used: number;
  allowed: number;
}

/** Error from the engine host or the License Server: `code` is BT-LIC-xxxx or BT-ENG-xxxx. */
export interface ForgeError {
  code: string;
  message: string;
  used?: number;
  allowed?: number;
}

export type ForgeResult<T> = { ok: true; value: T } | { ok: false; error: ForgeError };

export interface LicenseMethods {
  'license.status': { params: Record<string, never>; result: LicenseStatus };
  'license.refresh': { params: Record<string, never>; result: LicenseStatus };
  'license.signIn': { params: { email: string; password: string }; result: { licenses: LicenseSummary[] } };
  'license.licenses': { params: Record<string, never>; result: { licenses: LicenseSummary[] } };
  'license.signOut': { params: Record<string, never>; result: { signed_in: false } };
  'license.activate': { params: { license_id: string; label?: string }; result: LicenseStatus };
  'license.startTrial': { params: { label?: string }; result: LicenseStatus };
  'license.deactivate': { params: Record<string, never>; result: LicenseStatus };
  'license.checkWorkflow': { params: { nodes: WorkflowNode[] }; result: WorkflowCheck };
}

export type LicenseMethod = keyof LicenseMethods;

export interface LicenseBridge {
  status(): Promise<ForgeResult<LicenseStatus>>;
  refresh(): Promise<ForgeResult<LicenseStatus>>;
  signIn(email: string, password: string): Promise<ForgeResult<{ licenses: LicenseSummary[] }>>;
  licenses(): Promise<ForgeResult<{ licenses: LicenseSummary[] }>>;
  signOut(): Promise<ForgeResult<{ signed_in: false }>>;
  activate(licenseId: string): Promise<ForgeResult<LicenseStatus>>;
  startTrial(): Promise<ForgeResult<LicenseStatus>>;
  deactivate(): Promise<ForgeResult<LicenseStatus>>;
  checkWorkflow(nodes: WorkflowNode[]): Promise<ForgeResult<WorkflowCheck>>;
}
