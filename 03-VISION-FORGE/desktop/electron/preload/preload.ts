/**
 * Preload (sandboxed): the only bridge between the UI and the main process.
 * Exposes a fixed set of functions; no ipcRenderer, no Node.js objects reach the page.
 *
 * A sandboxed preload can only require('electron'), so this file must not import other modules at
 * runtime. Channel names are repeated here and checked against shared/ipc.ts by the type checker.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppInfo,
  AppSettingsPatch,
  CloseAnswer,
  SettingsView,
  CreateProjectRequest,
  ForgeBridge,
  ForgeResult,
  LicenseMethod,
  LicenseMethods,
  OpenProjectInfo,
  ProjectSettings,
  ProjectSummary,
  ProjectUpdate,
  RecentProject,
  WorkMethod,
  WorkMethods,
  AnnotationFormat,
  FlowGraph,
  UpdateStatus,
  PicturePreview,
} from '../../shared/ipc';

const IPC = {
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
} as const satisfies typeof import('../../shared/ipc').IPC;

function call<M extends LicenseMethod>(
  method: M,
  params: LicenseMethods[M]['params'],
): Promise<ForgeResult<LicenseMethods[M]['result']>> {
  return ipcRenderer.invoke(IPC.licenseCall, method, params) as Promise<
    ForgeResult<LicenseMethods[M]['result']>
  >;
}

const bridge: ForgeBridge = {
  app: Object.freeze({
    getInfo: () => ipcRenderer.invoke(IPC.getAppInfo) as Promise<AppInfo>,
    getSettings: () => ipcRenderer.invoke(IPC.settingsGet) as Promise<SettingsView>,
    setSettings: (patch: AppSettingsPatch) =>
      ipcRenderer.invoke(IPC.settingsSet, patch) as Promise<SettingsView | null>,
    chooseProjectsFolder: () =>
      ipcRenderer.invoke(IPC.settingsChooseProjectsFolder) as Promise<SettingsView | null>,
    recentLogs: () => ipcRenderer.invoke(IPC.logsRecent) as Promise<string[]>,
    openLogsFolder: () => ipcRenderer.invoke(IPC.logsOpenFolder) as Promise<boolean>,
    exportLogs: () => ipcRenderer.invoke(IPC.logsExport) as Promise<boolean>,
    saveHardwareReport: (text: string) =>
      ipcRenderer.invoke(IPC.hardwareSaveReport, text) as Promise<boolean>,
    onCloseRequest: (hear: (id: number) => void) => {
      // the renderer gets only the request id, never the IPC event
      const listener = (_event: unknown, id: unknown): void => {
        if (typeof id === 'number') hear(id);
      };
      ipcRenderer.on(IPC.closeRequested, listener);
      ipcRenderer.send(IPC.closeGuardReady);
      return () => {
        ipcRenderer.removeListener(IPC.closeRequested, listener);
      };
    },
    answerClose: (id: number, answer: CloseAnswer, pictures?: number) => {
      ipcRenderer.send(IPC.closeAnswer, { id, answer, pictures });
    },
  }),
  shell: Object.freeze({
    openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url) as Promise<boolean>,
    rendererReady: () => {
      ipcRenderer.send(IPC.rendererReady);
    },
  }),
  license: Object.freeze({
    status: () => call('license.status', {}),
    refresh: (force = false) => call('license.refresh', force ? { force: true } : {}),
    signIn: (email: string, password: string) => call('license.signIn', { email, password }),
    licenses: () => call('license.licenses', {}),
    signOut: () => call('license.signOut', {}),
    activate: (licenseId: string) => call('license.activate', { license_id: licenseId }),
    startTrial: () => call('license.startTrial', {}),
    deactivate: () => call('license.deactivate', {}),
    checkWorkflow: (nodes: { kind: string }[]) => call('license.checkWorkflow', { nodes }),
  }),
  project: Object.freeze({
    defaultLocation: () => ipcRenderer.invoke(IPC.projectDefaultLocation) as Promise<ForgeResult<string>>,
    chooseLocation: () => ipcRenderer.invoke(IPC.projectChooseLocation) as Promise<string | null>,
    create: (request: CreateProjectRequest) =>
      ipcRenderer.invoke(IPC.projectCreate, {
        name: request.name,
        task: request.task,
        location: request.location,
      }) as Promise<ForgeResult<ProjectSummary>>,
    chooseProject: () => ipcRenderer.invoke(IPC.projectChooseProject) as Promise<string | null>,
    open: (path: string) =>
      ipcRenderer.invoke(IPC.projectOpen, path) as Promise<ForgeResult<OpenProjectInfo>>,
    close: () => ipcRenderer.invoke(IPC.projectClose) as Promise<ForgeResult<{ open: false }>>,
    current: () => ipcRenderer.invoke(IPC.projectCurrent) as Promise<ForgeResult<OpenProjectInfo | null>>,
    recent: () =>
      ipcRenderer.invoke(IPC.projectRecent) as Promise<ForgeResult<{ projects: RecentProject[] }>>,
    forgetRecent: (path: string) =>
      ipcRenderer.invoke(IPC.projectForgetRecent, path) as Promise<ForgeResult<{ removed: boolean }>>,
    settings: () => ipcRenderer.invoke(IPC.projectSettings) as Promise<ForgeResult<ProjectSettings>>,
    update: (changes: ProjectUpdate) =>
      ipcRenderer.invoke(IPC.projectUpdate, { ...changes }) as Promise<ForgeResult<OpenProjectInfo>>,
    rollbackUpgrade: () =>
      ipcRenderer.invoke(IPC.projectRollbackUpgrade) as Promise<ForgeResult<OpenProjectInfo>>,
    importProject: () =>
      ipcRenderer.invoke(IPC.projectImport) as Promise<ForgeResult<{ job_id: string; name: string }> | null>,
    importedPath: (jobId: string) =>
      ipcRenderer.invoke(IPC.projectImported, jobId) as Promise<ForgeResult<string>>,
    backup: () =>
      ipcRenderer.invoke(IPC.projectBackup) as Promise<ForgeResult<{ job_id: string; file: string }> | null>,
  }),
  work: Object.freeze({
    call: <M extends WorkMethod>(method: M, params: WorkMethods[M]['params']) =>
      ipcRenderer.invoke(IPC.workCall, method, params) as Promise<ForgeResult<WorkMethods[M]['result']>>,
    importImages: (kind: 'files' | 'folder') =>
      ipcRenderer.invoke(IPC.workImport, kind) as Promise<ForgeResult<{ job_id: string }> | null>,
    predict: (name: string) =>
      ipcRenderer.invoke(IPC.workPredict, name) as Promise<ForgeResult<{
        job_id: string;
        preview: PicturePreview | null;
      }> | null>,
    reveal: (name: string) => ipcRenderer.invoke(IPC.workReveal, name) as Promise<boolean>,
    importVideo: (opts: { every_seconds: number; max_frames: number }) =>
      ipcRenderer.invoke(IPC.workImportVideo, opts) as Promise<ForgeResult<{ job_id: string }> | null>,
    importAnnotations: (format: AnnotationFormat) =>
      ipcRenderer.invoke(IPC.workImportAnnotations, format) as Promise<ForgeResult<{
        job_id: string;
      }> | null>,
    exportDataset: (versionId: number | null) =>
      ipcRenderer.invoke(IPC.workExportDataset, versionId) as Promise<ForgeResult<{
        job_id: string;
        folder: string;
      }> | null>,
    predictVideo: (name: string, opts: { frames: number; threshold: number; seconds?: number }) =>
      ipcRenderer.invoke(IPC.workPredictVideo, name, { ...opts }) as Promise<ForgeResult<{
        job_id: string;
        preview: string;
      }> | null>,
    predictFrame: (name: string, dataUrl: string) =>
      ipcRenderer.invoke(IPC.workPredictFrame, name, dataUrl) as Promise<ForgeResult<{
        job_id: string;
      }> | null>,
    reportPdf: (runId: number) =>
      ipcRenderer.invoke(IPC.workReportPdf, runId) as Promise<ForgeResult<{ file: string }> | null>,
    installAiOffline: () =>
      ipcRenderer.invoke(IPC.aiInstallOffline) as Promise<ForgeResult<{
        job_id: string;
        variant: 'cuda' | 'cpu';
      }> | null>,
    runWorkflowOnFolder: (params: { graph: FlowGraph; name?: string; debug?: boolean }) =>
      ipcRenderer.invoke(IPC.workWorkflowRunFolder, { ...params }) as Promise<ForgeResult<{
        job_id: string;
        images: number;
      }> | null>,
  }),
  update: Object.freeze({
    status: () => ipcRenderer.invoke(IPC.updateStatus) as Promise<UpdateStatus>,
    check: () => ipcRenderer.invoke(IPC.updateCheck) as Promise<UpdateStatus>,
    download: (kind: 'update' | 'rollback') =>
      ipcRenderer.invoke(
        IPC.updateDownload,
        kind === 'rollback' ? 'rollback' : 'update',
      ) as Promise<UpdateStatus>,
    install: () => ipcRenderer.invoke(IPC.updateInstall) as Promise<UpdateStatus>,
    cancel: () => ipcRenderer.invoke(IPC.updateCancel) as Promise<UpdateStatus>,
  }),
};

contextBridge.exposeInMainWorld('forge', Object.freeze(bridge));
