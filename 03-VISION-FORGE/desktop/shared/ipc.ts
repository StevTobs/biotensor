/**
 * IPC contract between the Electron main process and the renderer (BT-04.01.01, licensing BT-04.01.02,
 * projects BT-04.01.04–06).
 * The renderer never gets Node.js access: it can only call the functions listed in `ForgeBridge`,
 * exposed by the preload script through contextBridge. Main validates every message.
 */

export const IPC = {
  getAppInfo: 'forge:app:get-info',
  settingsGet: 'forge:settings:get',
  settingsSet: 'forge:settings:set',
  settingsChooseProjectsFolder: 'forge:settings:choose-projects-folder',
  logsRecent: 'forge:logs:recent',
  logsOpenFolder: 'forge:logs:open-folder',
  logsExport: 'forge:logs:export',
  hardwareSaveReport: 'forge:hardware:save-report',
  openExternal: 'forge:shell:open-external',
  rendererReady: 'forge:shell:renderer-ready',
  closeGuardReady: 'forge:app:close-guard-ready',
  closeRequested: 'forge:app:close-requested',
  closeAnswer: 'forge:app:close-answer',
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
  projectBackup: 'forge:project:backup',
  projectImport: 'forge:project:import',
  projectImported: 'forge:project:imported',
  workCall: 'forge:work:call',
  workImport: 'forge:work:import',
  workPredict: 'forge:work:predict',
  workReveal: 'forge:work:reveal',
  workImportVideo: 'forge:work:import-video',
  workImportAnnotations: 'forge:work:import-annotations',
  workExportDataset: 'forge:work:export-dataset',
  workPredictVideo: 'forge:work:predict-video',
  workPredictFrame: 'forge:work:predict-frame',
  workReportPdf: 'forge:work:report-pdf',
  workWorkflowRunFolder: 'forge:work:workflow-run-folder',
  aiInstallOffline: 'forge:ai:install-offline',
  projectRollbackUpgrade: 'forge:project:rollback-upgrade',
  updateStatus: 'forge:update:status',
  updateCheck: 'forge:update:check',
  updateDownload: 'forge:update:download',
  updateInstall: 'forge:update:install',
  updateCancel: 'forge:update:cancel',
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

/** BT-04.01.15 Application Settings (stored by the main process). */
export interface AppSettings {
  theme: 'dark' | 'light' | 'system';
  language: 'th' | 'en';
  /** System notifications when the window is in the background (BT-04.01.14). */
  desktopNotifications: boolean;
  /** Where new Projects go; null = Documents\BIOTENSOR Projects. Set only through the folder dialog. */
  projectsFolder: string | null;
}

export interface AppSettingsPatch {
  theme?: AppSettings['theme'];
  language?: AppSettings['language'];
  desktopNotifications?: boolean;
  resetProjectsFolder?: true;
}

export interface SettingsView {
  settings: AppSettings;
  /** The folder new Projects actually go to (the default when projectsFolder is null). */
  projectsFolder: string;
}

/**
 * BUG-02 P0: the renderer's answer to a close request. `busy` = it is saving or asking the user (the window
 * stays open); `close` = nothing is left unsaved; `discard` = the user confirmed closing without saving;
 * `cancel` = the user chose to stay.
 */
export type CloseAnswer = 'busy' | 'close' | 'discard' | 'cancel';

export interface ForgeBridge {
  readonly app: {
    getInfo(): Promise<AppInfo>;
    getSettings(): Promise<SettingsView>;
    /** Resolves null when the change is refused. */
    setSettings(patch: AppSettingsPatch): Promise<SettingsView | null>;
    /** System folder dialog; null when cancelled. */
    chooseProjectsFolder(): Promise<SettingsView | null>;
    /** BT-04.01.16: newest log lines (already masked). */
    recentLogs(): Promise<string[]>;
    openLogsFolder(): Promise<boolean>;
    /** Save dialog, then one text file with all kept logs; false when cancelled or failed. */
    exportLogs(): Promise<boolean>;
    /** BT-04.02.17: save dialog, then the hardware report as one text file; false when cancelled or failed. */
    saveHardwareReport(text: string): Promise<boolean>;
    /**
     * BUG-02 P0: main asks before the window closes; `hear(id)` gets every request. Subscribing also tells main
     * that close requests are answered from now on. Returns the unsubscribe function.
     */
    onCloseRequest(hear: (id: number) => void): () => void;
    /** Answers close request `id`; `pictures` = pictures with unsaved edits (for the log). */
    answerClose(id: number, answer: CloseAnswer, pictures?: number): void;
  };
  readonly shell: {
    /** Opens an allow-listed https URL in the system browser. Resolves false when refused. */
    openExternal(url: string): Promise<boolean>;
    /** Tells the main process the UI has rendered, so the splash screen can close. */
    rendererReady(): void;
  };
  readonly license: LicenseBridge;
  readonly project: ProjectBridge;
  readonly work: WorkBridge;
  readonly update: UpdateBridge;
}

// ---------------------------------------------------------------- auto update (BT-06.03.10–12)

export type UpdatePhase =
  'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'installing' | 'error';

export interface ReleaseView {
  version: string;
  releasedAt: string;
  notes: { th: string; en: string };
  size: number;
}

export interface UpdateStatus {
  /** false when this build has no update source / key (updates then come from the website only). */
  configured: boolean;
  current: string;
  phase: UpdatePhase;
  /** A verified newer release, if any. */
  latest: ReleaseView | null;
  /** The newest signed release older than the running one: what a rollback installs. */
  rollback: ReleaseView | null;
  progress: { done: number; total: number } | null;
  /** What is downloading or ready to install. */
  target: 'update' | 'rollback' | null;
  error: { code: string; message: string } | null;
  lastChecked: string | null;
  /** The install started before the last restart, and whether it worked. */
  lastInstall: { kind: 'update' | 'rollback'; from: string; to: string; ok: boolean } | null;
}

export interface UpdateBridge {
  status(): Promise<UpdateStatus>;
  check(): Promise<UpdateStatus>;
  download(kind: 'update' | 'rollback'): Promise<UpdateStatus>;
  /** Restarts into the downloaded version: the app closes, the installer runs and opens the new version. */
  install(): Promise<UpdateStatus>;
  cancel(): Promise<UpdateStatus>;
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
  /** BT-ENG-2202: classes that have too few labelled images. */
  classes?: string[];
  min_per_class?: number;
  /** BT-ENG-2202 `classes`: the Project task, how many classes it needs and how many have data. */
  task?: string;
  min_classes?: number;
  found?: number;
  /** Code reported by the AI engine (BT-ENG-3xxx / 4xxx) when a job failed there. */
  engine_code?: string;
}

export type ForgeResult<T> = { ok: true; value: T } | { ok: false; error: ForgeError };

export interface LicenseMethods {
  'license.status': { params: Record<string, never>; result: LicenseStatus };
  'license.refresh': { params: { force?: boolean }; result: LicenseStatus };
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
  refresh(force?: boolean): Promise<ForgeResult<LicenseStatus>>;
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
  /** BT-06.03.12: puts a Project upgraded by a newer version back to its pre-upgrade copy (keeps the newer one). */
  rollbackUpgrade(): Promise<ForgeResult<OpenProjectInfo>>;
  /**
   * Backs up the open Project into one zip file in a folder picked in the system dialog (BT-04.01.08).
   * Resolves null when the dialog is cancelled; otherwise a job to follow with `work.call('job.get')`.
   */
  backup(): Promise<ForgeResult<{ job_id: string; file: string }> | null>;
  /**
   * Imports a project file (.zip from Backup / Export) as a new Project (BT-04.01.09): the file and the target
   * folder are picked in system dialogs. Resolves null when a dialog is cancelled.
   */
  importProject(): Promise<ForgeResult<{ job_id: string; name: string }> | null>;
  /** After the import job completed: the new Project's folder, allowed for `open`. */
  importedPath(jobId: string): Promise<ForgeResult<string>>;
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
  /** When the last backup of this Project was made (BT-04.01.08), or null. */
  last_backup_at: string | null;
}

/** Result of a finished backup job (BT-04.01.08). */
export interface BackupResult {
  file: string;
  folder: string;
  bytes: number;
  files: number;
  created_at: string;
}

export interface OpenProjectInfo extends ProjectSummary {
  updated_at: string;
  created_with_app_version: string | null;
  read_only: boolean;
  read_only_reason: ReadOnlyReason | null;
  /** Result of `has()` for the Project's task feature key. */
  task_included: boolean;
  /** BT-04.01.11: what was cleaned up after the app last ended abnormally, or null. */
  recovered?: { interrupted_runs: number; temp_files: number } | null;
  /** BT-06.03.13: the Project was upgraded from an older schema on open; `backup` is the copy kept beside it. */
  migrated?: { from: number; to: number; backup: string } | null;
  /** BT-06.03.12: a Project from a newer version that can go back to its pre-upgrade copy. */
  rollback?: { file: string; schema_version: number } | null;
  /** Set on the result of rollbackUpgrade(): the newer database was kept as `kept`. */
  rolled_back?: { from_version: number; to_version: number; kept: string } | null;
}

// ---------------------------------------------------------------- dataset, labels, training, export
// (BT-04.03 Dataset Manager, BT-04.04 Annotation, BT-04.05 Training, BT-04.06 Evaluation, BT-05.01.01 Export)

export interface ImageItem {
  id: number;
  width: number;
  height: number;
  /** Class of the image's label, null when not labelled yet. */
  class_id: number | null;
  /** BT-04.04: number of boxes / polygons / masks (Detection and Segmentation Projects). */
  shapes?: number;
}

export type ImageFilter = 'all' | 'unlabeled' | 'labeled' | 'review' | number;

export interface ProjectClass {
  id: number;
  name: string;
  color: string;
}

export interface DatasetStats {
  images: number;
  labeled: number;
  unlabeled: number;
  per_class: { class_id: number; count: number }[];
}

export type JobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface JobInfo<R = unknown> {
  id: string;
  kind:
    | 'import'
    | 'train'
    | 'export'
    | 'predict'
    | 'backup'
    | 'project_import'
    | 'ai_install'
    | 'weights'
    | 'benchmark'
    | 'quality'
    | 'dataset_export'
    | 'autolabel'
    | 'speed'
    | 'predict_video'
    | 'workflow'
    | 'workflow_preview'
    | 'ai_engine_update'
    | 'package';
  status: JobStatus;
  progress: number;
  detail: Record<string, unknown>;
  result: R | null;
  error: ForgeError | null;
  /** Seconds since the epoch (host clock). Absent from very old hosts. */
  started_at?: number;
  finished_at?: number | null;
  /** B-09: the Project folder the job ran on ('' for app jobs such as the AI engine install). */
  project?: string;
  /** B-09: the ids / paths in the result; all that a job listed again after a restart still knows of it. */
  result_ref?: Record<string, string | number> | null;
}

/** BT-06.03.03: can this build install the AI engine, and is it installed. */
export interface AiStatus {
  can_install: boolean;
  installed: boolean;
  installing: boolean;
  /** An NVIDIA driver was found, so the CUDA build of PyTorch is installed. */
  gpu: boolean;
  /** B-17: is the installed engine the one shipped with this app? (updated by itself at start-up) */
  engine?: 'current' | 'outdated' | 'damaged' | 'updating' | 'failed' | 'not_installed' | 'not_managed';
  engine_error?: ForgeError | null;
}

/** B-14 one pinned pretrained weights file on this computer. */
export interface WeightsFile {
  key: string;
  file: string;
  bytes: number;
  /** where a repair downloads it from (the installer's pin) */
  host: string;
  /** `corrupt` is only known when the status was asked with `verify` */
  state: 'ok' | 'missing' | 'wrong_size' | 'corrupt';
}

export interface WeightsStatus {
  can_repair: boolean;
  /** why it cannot: a developer build has no pinned list */
  reason?: 'no_manifest' | 'manifest_unreadable';
  repairing: boolean;
  verified?: boolean;
  files: WeightsFile[];
}

/** BT-04.04: mask as row-major run lengths (first run is background); size is [height, width]. */
export interface Rle {
  size: [number, number];
  counts: number[];
}

/** BT-04.04: one box / polygon / mask on an image, in image pixels. */
export interface Shape {
  id?: number;
  class_id: number;
  kind: 'box' | 'polygon' | 'mask';
  box?: [number, number, number, number];
  points?: [number, number][];
  mask?: Rle;
  origin?: 'manual' | 'model' | 'imported';
  confidence?: number | null;
  review?: 'none' | 'accepted' | 'rejected';
}

export interface AnnotationIssue {
  code: 'unlabeled' | 'tiny' | 'outside' | 'duplicate' | 'no_shapes';
  count?: number;
  annotation_id?: number;
  image_id?: number;
}

/** BT-04.03.13 quality check summary. */
export interface QualityReport {
  assessed_at: string | null;
  images?: number;
  issues?: Partial<Record<QualityIssue, number>>;
  flagged?: { id: number; issues: QualityIssue[]; score: number | null }[];
  near_duplicate_groups?: number;
  near_duplicate_images?: number;
}
export type QualityIssue = 'blurry' | 'dark' | 'bright' | 'low_contrast' | 'small' | 'unreadable';

/** BT-04.03.14 / 16: balance and leakage. */
export interface DatasetAnalysis {
  /** Classification: images per class. Detection / Segmentation (B-04): objects per class, `images` = pictures. */
  per_class: { class_id: number; name: string; count: number; images?: number }[];
  labeled: number;
  imbalance_ratio: number | null;
  warnings: {
    code: 'imbalanced' | 'minority' | 'empty' | 'unannotated' | 'invalid' | 'pending';
    class_id?: number;
    ratio?: number;
    share?: number;
    count?: number;
    counts?: Partial<Record<ShapeProblem, number>>;
  }[];
  groups: number;
  leakage: { by_image: number; by_session: number };
  quality_checked: boolean;
  task?: OpenProjectInfo['task'];
  images?: number;
  annotated?: number;
  unannotated?: number;
  /** Train / Val / Test a version saved now would get (split by image). */
  split?: Partial<Record<'train' | 'val' | 'test', number>>;
  shapes?: ShapeStats;
}

/** B-04 problems in drawn shapes that hurt training. */
export type ShapeProblem = 'tiny' | 'outside' | 'degenerate' | 'missing_mask' | 'duplicate';

export interface Spread {
  min: number;
  median: number;
  max: number;
}

/** B-04 what was drawn in a Detection / Segmentation Project (usable shapes only). */
export interface ShapeStats {
  objects: Record<'box' | 'polygon' | 'mask', number>;
  boxes: { count: number; width: Spread | null; height: Spread | null; area_share: Spread | null };
  polygon_points: Spread | null;
  invalid: Record<ShapeProblem, number>;
  pending_suggestions: number;
  rejected: number;
}

/** BT-04.03.18 frozen dataset version. */
export interface DatasetVersion {
  id: number;
  name: string;
  split_by: 'image' | 'session';
  seed: number;
  created_at: string;
  sha256: string;
  images: number;
  runs: number;
  split: Partial<Record<'train' | 'val' | 'test', number>>;
}

/** BT-04.02: what the hardware check found (all detected locally; nothing leaves the computer). */
export interface GpuInfo {
  vendor: string;
  name: string;
  vram_bytes: number | null;
  vram_free_bytes: number | null;
  driver: string;
  compute_capability: number | null;
  driver_cuda: string | null;
}

export type CudaState = 'ok' | 'no_gpu' | 'gpu_too_old' | 'engine_missing' | 'cpu_build' | 'driver_too_old';

export interface HardwareWarning {
  code: 'low_ram' | 'low_vram' | 'low_disk' | 'ram_busy' | 'gpu_unused';
  have?: number;
  need?: number;
  reason?: string;
}

export interface BenchmarkResult {
  device: 'cuda' | 'cpu';
  gpu?: string;
  architecture: string;
  image_size: number;
  batch_requested: number;
  batch_ok: number;
  train_images_per_second: number;
  inference_fps: number;
  inference_fps_by_size: Record<string, number>;
  peak_vram_bytes: number | null;
  synthetic: true;
}

export interface HardwareInfo {
  cpu: { name: string; logical_cores: number; architecture?: string };
  ram: { total_bytes: number; available_bytes: number };
  disk: { path: string; total_bytes: number; free_bytes: number };
  gpus: GpuInfo[];
  video: { name: string; driver: string }[];
  accelerators: { name: string }[];
  os: string;
  engine: {
    available: boolean;
    device?: string | null;
    torch?: string | null;
    cuda?: string | null;
    reason?: string | null;
  };
  cuda: {
    state: CudaState;
    torch_cuda?: string | null;
    driver_cuda?: string | null;
    compute_capability?: number;
    required?: number;
  };
  recommended: {
    device: 'cuda' | 'cpu';
    cpu_fallback: boolean;
    fallback_reason: CudaState | null;
    batch_size: number;
    image_size: number;
    architecture: string;
    warnings: HardwareWarning[];
  };
  benchmark: BenchmarkResult | null;
}

export interface TrainEstimate {
  train_seconds: number | null;
  images: number;
  epochs: number;
  inference_fps: number | null;
  approximate: true;
}

/** BT-04.01.13: what `job.list` returns per job (no result payload). */
export type JobSummary = Omit<JobInfo, 'result'>;

/** Result of an Auto Label job (BT-04.04.12). */
/** BT-04.04.12 What the ready-made COCO detector would label in the open project. */
export interface CocoInfo {
  /** This build pins the COCO detector weights. */
  available: boolean;
  /** Only Detection projects can use it. */
  task_ok: boolean;
  /** Project Class -> the COCO objects it collects. */
  matches: { class: string; coco: string[] }[];
  /** The weights are already on this computer (otherwise downloaded once, `bytes` long). */
  downloaded: boolean;
  bytes: number;
}

export interface AutoLabelResult {
  images: number;
  labelled: number;
  suggestions: number;
  unreadable: number;
  unknown_classes: string[];
}

export interface ImportCounts {
  total: number;
  done: number;
  imported: number;
  duplicates: number;
  corrupted: number;
  unsupported: number;
}

export interface Architecture {
  name: string;
  task: ProjectTask;
  label: string;
  description: string;
}

export interface TrainConfig {
  architecture: string;
  epochs: number;
  batch_size: number;
  learning_rate: number;
  image_size: number;
  device: 'auto' | 'cpu' | 'cuda';
  pretrained: boolean;
  /** BT-04.05.13 */
  optimizer?: 'adamw' | 'sgd';
  /** BT-04.05.14 (defaults: flip, scale and color on) */
  augment?: Partial<Record<AugmentKey, boolean>>;
  patience?: number;
}

export type AugmentKey = 'flip' | 'vflip' | 'rotate' | 'scale' | 'color';

/** BT-04.05.33-35 resource use sampled while training. */
export interface ResourceUse {
  cpu_percent?: number;
  ram_used_bytes?: number;
  ram_total_bytes?: number;
  gpu_percent?: number;
  vram_used_bytes?: number;
  vram_total_bytes?: number;
}

export interface TrainOptions {
  available: boolean;
  reason?:
    | 'not_installed'
    | 'probe_failed'
    // B-17: the installed engine is being updated to this app's / does not match it
    | 'engine_updating'
    | 'engine_outdated'
    | 'engine_damaged'
    | 'engine_failed';
  device?: 'cpu' | 'cuda';
  gpu?: string;
  vram_bytes?: number;
  cuda?: string;
  torch?: string;
  cpu_threads?: number;
  cuda_available?: boolean;
  architectures?: Architecture[];
  default_architecture?: string;
  default_by_task?: Partial<Record<ProjectTask, string>>;
  pretrained?: Record<string, boolean>;
  defaults?: TrainConfig & { patience: number; seed: number };
}

export interface EpochMetrics {
  epoch: number;
  train_loss: number;
  /** Classification */
  train_accuracy?: number;
  val_loss?: number;
  val_accuracy?: number;
  /** BT-04.05.29-32: macro P / R / F1 (classification) or at score 0.5, IoU 0.5 (detection). */
  val_precision?: number;
  val_recall?: number;
  val_f1?: number;
  /** Detection / segmentation */
  val_map50?: number;
  val_map?: number;
  best?: boolean;
}

export interface EvaluationCurves {
  /** [recall, precision] */
  pr: [number, number][];
  /** [confidence, f1] */
  f1_confidence: [number, number][];
}

export interface ClassificationEvaluation {
  task?: 'classification';
  images: number;
  accuracy: number;
  macro_precision: number;
  macro_recall: number;
  macro_f1: number;
  per_class: { precision: number; recall: number; f1: number; support: number }[];
  /** Rows: true class, columns: predicted class (model class order). */
  confusion: number[][];
  curves?: EvaluationCurves;
  /** BT-04.06.07-08: wrongly classified test pictures. */
  errors?: { index: number; image_id?: number; true: number; pred: number; score: number }[];
}

export interface DetectionEvaluation {
  task: 'detection' | 'instance-segmentation';
  images: number;
  objects: number;
  map50: number;
  map: number;
  precision: number;
  recall: number;
  f1: number;
  mean_iou: number;
  iou_kind: 'box' | 'mask';
  score_threshold: number;
  /** B-10: IoU a prediction needs to count as finding an object (0.5). Absent in older runs. */
  iou_threshold?: number;
  /**
   * B-10 (masks only): pixel Dice over the Test set, mean of the classes with objects; null when no class has
   * pixels. Absent in older runs and for Detection.
   */
  dice?: number | null;
  /** B-10 (masks only): mean Dice of the correctly found objects (the same ones as `mean_iou`). */
  matched_dice?: number | null;
  /**
   * B-10: rows = true class + a last "background" row (false detections), columns = predicted class + a last
   * "missed" column; predictions with confidence >= score_threshold matched at IoU >= iou_threshold.
   */
  confusion_matrix?: number[][];
  per_class: {
    ap50: number;
    ap: number;
    precision: number;
    recall: number;
    f1: number;
    support: number;
    tp: number;
    fp: number;
    fn: number;
    /** B-10 (masks only): pixel Dice of the class; null when it has no pixels anywhere. */
    dice?: number | null;
  }[];
  curves: EvaluationCurves;
  /** BT-04.06.07-08: test pictures with false positives / false negatives, worst first. */
  errors: { index: number; image_id?: number; fp: number; fn: number }[];
}

export type Evaluation = ClassificationEvaluation | DetectionEvaluation;

export function isDetectionEvaluation(e: Evaluation): e is DetectionEvaluation {
  return e.task === 'detection' || e.task === 'instance-segmentation';
}

export interface TrainingRun {
  id: number;
  architecture: string;
  config: TrainConfig;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  /** BT-04.05.18 / .23: has a resume point (last.pt) */
  resumable?: boolean;
  test_map50?: number | null;
  error_code: string | null;
  started_at: string | null;
  ended_at: string | null;
  hardware: { device: string; gpu?: string | null } | null;
  /** BT-04.06.15 model versions: v1, v2 … in creation order, with a short weights hash. */
  model: {
    id: number;
    name: string;
    version?: number | null;
    sha256?: string;
    created_at?: string | null;
  } | null;
  dataset_version?: { id: number; name: string } | null;
  /** All Test-set numbers of the run (BT-04.06.14 compare). */
  test_metrics?: Record<string, number>;
  test_accuracy: number | null;
}

export interface RunDetail {
  run_id: number;
  epochs: EpochMetrics[];
  evaluation: Evaluation | null;
  classes: { id: number; name: string }[] | null;
  split: Partial<Record<'train' | 'val' | 'test', number>>;
}

export interface ExportInfo {
  name: string;
  task: ProjectTask;
  architecture: string;
  classes: string[];
  created_at: string | null;
  speed?: SpeedResult | null;
}

// ---------------------------------------------------------------- BT-04.07 Workflow Designer

export type FlowKind = 'input' | 'model' | 'output';

export interface FlowNode {
  id: string;
  kind: FlowKind;
  x: number;
  y: number;
  config: {
    source?: 'project' | 'folder';
    export?: string;
    threshold?: number;
    classes?: string[];
    crop?: boolean;
    label?: string;
    format?: 'csv' | 'json';
  };
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: { from: string; to: string }[];
}

export interface FlowProblem {
  code: string;
  node?: string | null;
}

export interface FlowCheck {
  problems: FlowProblem[];
  ai_nodes: { used: number | null; allowed: number | null; ok: boolean; code?: string };
  valid: boolean;
}

export interface FlowSummary {
  id: number;
  name: string;
  version: number;
  versions: number;
  updated_at: string;
  nodes: number;
  ai_nodes: number;
}

export interface FlowRecord {
  image: string;
  image_id?: number;
  /** box = [x, y, width, height] in pixels of the original picture. */
  results: { node: string; class: string | null; score: number; box?: [number, number, number, number] }[];
}

export interface FlowTrace {
  node: string;
  kind: FlowKind;
  in: number;
  out: number;
  ms: number;
  errors?: number;
  samples?: FlowRecord[];
}

/** BT-04.06.18 numbers from one Output: per picture, and per class over all pictures. */
export interface FlowMeasure {
  images: number;
  images_with_results: number;
  classes: {
    class: string;
    count: number;
    images: number;
    area_min: number | null;
    area_mean: number | null;
    area_max: number | null;
    mean_score: number | null;
  }[];
  rows: {
    image: string;
    objects: number;
    counts: Record<string, number>;
    area_px: number | null;
    area_percent: number | null;
    mean_score: number | null;
  }[];
}

export interface FlowRunResult {
  images: number;
  folder: string;
  files: string[];
  outputs: Record<string, number>;
  counts: Record<string, number>;
  /** Per Output node; rows are capped at 200 here (the summary CSV has every picture). */
  measures?: Record<string, FlowMeasure>;
  trace: FlowTrace[];
}

export interface FlowPreviewResult {
  image: string;
  image_id: number | null;
  outputs: Record<string, FlowRecord[]>;
  trace: FlowTrace[];
  debug: boolean;
  measures?: Record<string, FlowMeasure>;
}

export interface SpeedResult {
  device: 'cpu' | 'cuda';
  device_name: string;
  input: [number, number];
  runs: number;
  mean_ms: number;
  p50_ms: number;
  p95_ms: number;
  fps: number | null;
  measured_at?: string;
}

/** BT-04.06.11 model test on a video (evenly spaced frames). */
export interface VideoTestResult {
  video: string;
  fps: number;
  total_frames: number;
  threshold: number;
  counts: Record<string, number>;
  /** only the first N seconds were tested; null = the whole video */
  seconds?: number | null;
  frames: {
    frame: number;
    time_s: number;
    /** tested frame n of this test: bt-image://preview/<job id>/<n> (BT-04.06.11) */
    index?: number;
    label?: { class: string | null; score: number };
    objects?: {
      class: string | null;
      score: number;
      box: [number, number, number, number];
      /** Instance Segmentation: the model's own mask in frame pixels (the first 10 objects of a frame) */
      mask?: Rle;
    }[];
    error?: string;
  }[];
}

export interface Prediction {
  class_id: number;
  name: string;
  score: number;
}

/** The tested picture, shrunk for display; width / height are the original size in pixels. */
export interface PicturePreview {
  url: string;
  width: number;
  height: number;
}

export interface Detection extends Prediction {
  /** [x, y, width, height] in pixels of the tested picture */
  box: [number, number, number, number];
  /** B-07 Instance Segmentation: the mask the model predicted, in pixels of the tested picture */
  mask?: Rle;
}

export interface WorkMethods {
  'dataset.list': {
    params: { offset: number; limit: number; filter: ImageFilter };
    result: { total: number; items: ImageItem[] };
  };
  /** where a picture sits in `dataset.list` for the same filter (null = not in that list) */
  'dataset.position': {
    params: { image_id: number; filter: ImageFilter };
    result: { index: number | null };
  };
  'dataset.stats': { params: Record<string, never>; result: DatasetStats };
  'dataset.remove': { params: { image_ids: number[] }; result: { removed: number } };
  'class.list': { params: Record<string, never>; result: { classes: ProjectClass[] } };
  'class.create': { params: { name: string; color?: string }; result: ProjectClass };
  'class.update': { params: { id: number; name?: string; color?: string }; result: ProjectClass };
  'class.delete': { params: { id: number }; result: { deleted: true; labels_removed: number } };
  'annotation.setLabel': {
    params: { image_ids: number[]; class_id: number | null };
    result: { updated: number };
  };
  'job.get': { params: { id: string }; result: JobInfo };
  'job.cancel': { params: { id: string }; result: { cancelled: boolean } };
  'job.list': { params: { active?: boolean }; result: { jobs: JobSummary[] } };
  'ai.status': { params: Record<string, never>; result: AiStatus };
  'ai.weights': { params: { verify?: boolean }; result: WeightsStatus };
  'ai.repairWeights': {
    params: Record<string, never>;
    result: { job_id: string; bytes: number; offline: boolean };
  };
  'ai.updateEngine': { params: Record<string, never>; result: { job_id: string } };
  'annotation.shapes': {
    params: { image_id: number };
    result: { image: { id: number; width: number; height: number }; shapes: Shape[] };
  };
  'annotation.saveShapes': {
    params: { image_id: number; shapes: Shape[] };
    result: { saved: number; shapes: Shape[] };
  };
  'annotation.review': {
    params: { annotation_ids: number[]; review: 'none' | 'accepted' | 'rejected' };
    result: { updated: number };
  };
  'annotation.pending': {
    params: { limit?: number };
    result: {
      total: number;
      items: {
        id: number;
        image_id: number;
        class_id: number;
        kind: string;
        confidence: number | null;
        origin: string;
      }[];
    };
  };
  /** BT-04.04.12 / .14 / .15 suggestions from an exported model of this project (stored for review) */
  'annotation.autoLabel': {
    params: {
      name?: string;
      /** "coco": the ready-made COCO detector instead of a model of this project (Detection only). */
      source?: 'model' | 'coco';
      threshold?: number;
      scope?: 'unlabeled' | 'selected';
      image_ids?: number[];
    };
    result: { job_id: string; images: number };
  };
  'annotation.cocoInfo': { params: Record<string, never>; result: CocoInfo };
  /** BT-04.04.13 Interactive Segmentation: cut one object out of a box (hints refine it). */
  'annotation.segmentAssist': {
    params: {
      image_id: number;
      box: [number, number, number, number];
      include?: [number, number][];
      exclude?: [number, number][];
    };
    result: { mask: Rle; area: number; box: [number, number, number, number] };
  };
  'annotation.clearSuggestions': { params: Record<string, never>; result: { removed: number } };
  'annotation.quality': {
    params: Record<string, never>;
    result: { counts: Partial<Record<AnnotationIssue['code'], number>>; issues: AnnotationIssue[] };
  };
  'dataset.quality': { params: Record<string, never>; result: { job_id: string } };
  'dataset.qualityReport': { params: Record<string, never>; result: QualityReport };
  'dataset.analysis': { params: { seed?: number }; result: DatasetAnalysis };
  'dataset.versions': { params: Record<string, never>; result: { versions: DatasetVersion[] } };
  'dataset.freeze': {
    params: { name: string; split_by?: 'image' | 'session'; seed?: number };
    result: { id: number; split: Record<'train' | 'val' | 'test', number> };
  };
  'hardware.info': { params: { refresh?: boolean }; result: HardwareInfo };
  'hardware.benchmark': {
    params: {
      device?: 'auto' | 'cuda' | 'cpu';
      architecture?: string;
      image_size?: number;
      batch_size?: number;
    };
    result: { job_id: string };
  };
  'hardware.estimate': {
    params: { images: number; epochs: number };
    result: { estimate: TrainEstimate | null };
  };
  'ai.install': {
    params: { variant?: 'auto' | 'cuda' | 'cpu' };
    result: { job_id: string; variant: 'cuda' | 'cpu'; offline?: boolean };
  };
  'train.options': { params: Record<string, never>; result: TrainOptions };
  'train.start': {
    params: Partial<TrainConfig> & { split_by?: 'image' | 'session'; version_id?: number; queue?: boolean };
    result:
      | { job_id: string; run_id: number; split: Record<'train' | 'val' | 'test', number> }
      | { queued: true; queue_id: number; position: number };
  };
  'train.resume': {
    params: { run_id: number };
    result: { job_id: string; run_id: number; split: Record<'train' | 'val' | 'test', number> };
  };
  'train.queue': {
    params: Record<string, never>;
    result: {
      queue: { id: number; position: number; queued_at: string; architecture?: string; epochs?: number }[];
    };
  };
  'train.unqueue': { params: { id: number }; result: { removed: number } };
  'train.stop': { params: Record<string, never>; result: { stopping: boolean } };
  'train.runs': {
    params: Record<string, never>;
    result: { runs: TrainingRun[]; running_job: string | null };
  };
  'train.run': { params: { run_id: number }; result: RunDetail };
  'export.run': { params: { model_id: number }; result: { job_id: string; name: string } };
  /** B-03: a Vision Runtime package (.btpkg, ONNX FP32) of an exported model. */
  'export.package': { params: { name: string }; result: { job_id: string; package: string } };
  'export.list': { params: Record<string, never>; result: { exports: ExportInfo[] } };
  // BT-04.07 Workflow Designer
  'workflow.validate': { params: { graph: FlowGraph }; result: FlowCheck };
  'workflow.save': {
    params: { name: string; graph: FlowGraph; new_version?: boolean };
    result: { id: number; name: string; version: number; updated_at: string };
  };
  'workflow.list': { params: Record<string, never>; result: { workflows: FlowSummary[] } };
  'workflow.get': {
    params: { id: number };
    result: { id: number; name: string; version: number; graph: FlowGraph; updated_at: string };
  };
  'workflow.versions': {
    params: { name: string };
    result: { versions: { id: number; version: number; updated_at: string }[] };
  };
  'workflow.delete': { params: { name: string }; result: { removed: number } };
  /** Runs on this project's pictures (a folder goes through the main process dialog instead). */
  'workflow.run': {
    params: { graph: FlowGraph; name?: string; debug?: boolean; limit?: number };
    result: { job_id: string; images: number };
  };
  'workflow.preview': { params: { graph: FlowGraph; image_id: number }; result: { job_id: string } };
  /** BT-04.06.13 inference speed (batch 1) on this computer; the result is kept with the export. */
  'export.speed': { params: { name: string; device?: 'auto' | 'cpu' | 'cuda' }; result: { job_id: string } };
  // BT-04.01.12 Undo / Redo (labels of the next step, null when there is none)
  'history.state': { params: Record<string, never>; result: HistoryState };
  'history.undo': { params: Record<string, never>; result: HistoryState & { done: string } };
  'history.redo': { params: Record<string, never>; result: HistoryState & { done: string } };
}

export interface HistoryState {
  undo: string | null;
  redo: string | null;
}

export type WorkMethod = keyof WorkMethods;

export interface WorkBridge {
  call<M extends WorkMethod>(
    method: M,
    params: WorkMethods[M]['params'],
  ): Promise<ForgeResult<WorkMethods[M]['result']>>;
  /** Opens the system dialog (pictures or a folder) and imports what the user picked. null = cancelled. */
  importImages(kind: 'files' | 'folder'): Promise<ForgeResult<{ job_id: string }> | null>;
  /** Opens a picture dialog and runs an exported model on it. null = cancelled. */
  predict(
    exportName: string,
  ): Promise<ForgeResult<{ job_id: string; preview: PicturePreview | null }> | null>;
  /** Shows an exported model's folder in the system file manager. */
  reveal(exportName: string): Promise<boolean>;
  /** BT-04.03.03-04: video dialog, then frames every `every_seconds` (at most `max_frames` per video). */
  importVideo(opts: {
    every_seconds: number;
    max_frames: number;
  }): Promise<ForgeResult<{ job_id: string }> | null>;
  /** BT-04.03.05-08: folder (or COCO .json) dialog, then pictures with their existing annotations. */
  importAnnotations(format: AnnotationFormat): Promise<ForgeResult<{ job_id: string }> | null>;
  /** BT-04.03.20: folder dialog, then the dataset (or a frozen version) as <split>/<class>/<image> + labels.csv. */
  exportDataset(versionId: number | null): Promise<ForgeResult<{ job_id: string; folder: string }> | null>;
  /** BT-04.06.11: video dialog, then the model on `frames` evenly spaced frames. null = cancelled. */
  predictVideo(
    exportName: string,
    /** seconds: test only the start of the video (the preview clip). */
    opts: { frames: number; threshold: number; seconds?: number },
    /** preview: a bt-video:// URL of the picked video, playable in the app window. */
  ): Promise<ForgeResult<{ job_id: string; preview: string }> | null>;
  /** BT-04.06.12: one camera frame (PNG / JPEG data URL, at most 8 MB) through the model. */
  predictFrame(exportName: string, dataUrl: string): Promise<ForgeResult<{ job_id: string }> | null>;
  /** BT-04.06.16: save dialog, then the run's evaluation report as PDF. null = cancelled. */
  reportPdf(runId: number): Promise<ForgeResult<{ file: string }> | null>;
  /** BT-04.07.06: folder dialog, then the workflow on the pictures in it. null = cancelled. */
  runWorkflowOnFolder(params: {
    graph: FlowGraph;
    name?: string;
    debug?: boolean;
  }): Promise<ForgeResult<{ job_id: string; images: number }> | null>;
  /** BT-06.03.09: folder dialog, then the AI Engine from an offline pack (no internet). null = cancelled. */
  installAiOffline(): Promise<ForgeResult<{ job_id: string; variant: 'cuda' | 'cpu' }> | null>;
}

export type AnnotationFormat = 'imagefolder' | 'yolo' | 'coco' | 'voc';

/** URL of an image of the open project for <img src> (served by the main process, never a file path). */
export function imageUrl(projectId: string, imageId: number, kind: 'thumb' | 'full' = 'thumb'): string {
  return `bt-image://${kind}/${String(imageId)}?p=${encodeURIComponent(projectId)}`;
}
