/**
 * IPC contract between the Electron main process and the renderer (BT-04.01.01, licensing BT-04.01.02,
 * projects BT-04.01.04–06).
 * The renderer never gets Node.js access: it can only call the functions listed in `ForgeBridge`,
 * exposed by the preload script through contextBridge. Main validates every message.
 */

export const IPC = {
  getAppInfo: 'forge:app:get-info',
  openExternal: 'forge:shell:open-external',
  rendererReady: 'forge:shell:renderer-ready',
  licenseCall: 'forge:license:call',
  projectDefaultLocation: 'forge:project:default-location',
  projectChooseLocation: 'forge:project:choose-location',
  projectCreate: 'forge:project:create',
  projectChooseProject: 'forge:project:choose-project',
  projectOpen: 'forge:project:open',
  projectClose: 'forge:project:close',
  projectCurrent: 'forge:project:current',
  projectRecent: 'forge:project:recent',
  projectForgetRecent: 'forge:project:forget-recent',
  projectSettings: 'forge:project:settings',
  projectUpdate: 'forge:project:update',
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
  readonly project: ProjectBridge;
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
  /** Why a value was refused, e.g. BT-ENG-2001 `forbidden_character`. */
  reason?: string;
  /** Licence feature key a refusal is about, e.g. `forge.task.segmentation`. */
  feature?: string;
  /** BT-ENG-2010: the other program is on this computer (false: another computer, shared folder). */
  same_computer?: boolean;
  /** BT-ENG-2014: why the open Project is read-only. */
  read_only_reason?: ReadOnlyReason;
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

// ---------------------------------------------------------------- projects (BT-04.01.04)

export type ProjectTask = 'classification' | 'detection' | 'instance-segmentation';

export interface CreateProjectRequest {
  name: string;
  task: ProjectTask;
  /** Parent folder: the default Projects folder or one the user picked in the folder dialog. */
  location: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  task: ProjectTask;
  /** Full path of the Project folder on this computer. */
  path: string;
  created_at: string;
  schema_version: number;
}

export interface ProjectBridge {
  /** Documents/BIOTENSOR Projects, created when missing. */
  defaultLocation(): Promise<ForgeResult<string>>;
  /** Opens the system folder dialog. Resolves null when cancelled. */
  chooseLocation(): Promise<string | null>;
  create(request: CreateProjectRequest): Promise<ForgeResult<ProjectSummary>>;
  /** Opens the system folder dialog to pick a Project folder. Resolves null when cancelled. */
  chooseProject(): Promise<string | null>;
  /** Opens a Project picked in the dialog or created in this session (BT-04.01.05). */
  open(path: string): Promise<ForgeResult<OpenProjectInfo>>;
  close(): Promise<ForgeResult<{ open: false }>>;
  /** The Project the engine has open (still open after a UI reload), or null. */
  current(): Promise<ForgeResult<OpenProjectInfo | null>>;
  /** Projects opened on this computer, newest first (BT-04.01.06). */
  recent(): Promise<ForgeResult<{ projects: RecentProject[] }>>;
  /** Removes an entry from the list (the Project itself is not touched). */
  forgetRecent(path: string): Promise<ForgeResult<{ removed: boolean }>>;
  /** Details of the open Project for the settings page (BT-04.01.07). */
  settings(): Promise<ForgeResult<ProjectSettings>>;
  /** Renames the open Project and / or changes its task; the folder keeps its name. */
  update(changes: ProjectUpdate): Promise<ForgeResult<OpenProjectInfo>>;
}

export interface RecentProject {
  path: string;
  name: string;
  task: ProjectTask;
  opened_at: string;
  /** The folder still holds a project.db (false: moved, deleted or on a removed drive). */
  available: boolean;
  is_open: boolean;
}

/** Why an open Project cannot be changed. */
export type ReadOnlyReason = 'licence' | 'newer_schema' | 'folder_read_only';

export interface ProjectUpdate {
  name?: string;
  task?: ProjectTask;
}

export interface ProjectSettings extends OpenProjectInfo {
  images: number;
  annotations: number;
  classes: number;
  training_runs: number;
  models: number;
  size_bytes: number;
  size_files: number;
  /** false when counting stopped early on a very large Project. */
  size_complete: boolean;
  /** The task cannot change once there are annotations or training runs. */
  task_locked: boolean;
}

export interface OpenProjectInfo extends ProjectSummary {
  updated_at: string;
  created_with_app_version: string | null;
  read_only: boolean;
  read_only_reason: ReadOnlyReason | null;
  /** Result of `has()` for the Project's task feature key. */
  task_included: boolean;
}
