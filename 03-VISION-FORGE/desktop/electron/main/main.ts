/**
 * BIOTENSOR Vision Forge: Electron main process (BT-04.01.01 Application Shell, BT-04.01.02 licensing,
 * BT-04.01.04–05 projects).
 * Security model: sandboxed renderer without Node.js, content served from the app:// scheme with a strict
 * CSP, every navigation / new window / permission refused unless explicitly allowed, IPC sender checked.
 */
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, promises as fs } from 'node:fs';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  session,
  shell,
  type WebContents,
} from 'electron';
import { IPC, type AppInfo, type ForgeResult, type SettingsView, type UpdateStatus } from '../../shared/ipc';
import { CloseGuard, askNativeClose, parseCloseAnswer, wireCloseGuard } from './close-guard';
import { EngineClient } from './engine';
import { resolveConfigPath, resolveEngineLaunch } from './engine-launch';
import { Updater, parseUpdateConfig } from './updater';
import { LICENSE_TIMEOUT_MS, isLicenseMethod, sanitizeLicenseParams } from './license-params';
import {
  DEFAULT_PROJECTS_FOLDER,
  PROJECT_CREATE_TIMEOUT_MS,
  PROJECT_OPEN_TIMEOUT_MS,
  ProjectLocations,
  projectPathOf,
  recentPathsOf,
  sanitizeCreateProject,
  sanitizeOpenProject,
  sanitizeProjectUpdate,
} from './project-params';
import {
  APP_HOST,
  APP_ORIGIN,
  APP_SCHEME,
  CONTENT_SECURITY_POLICY,
  DEFAULT_WINDOW,
  MIN_WINDOW,
  clampZoom,
  nextZoom,
  zoomKey,
  SPLASH_MIN_MS,
  isAllowedExternalUrl,
  isTrustedRendererUrl,
  mimeTypeFor,
  resolveAppRequest,
} from './policy';
import { loadWindowState, saveWindowState, trackWindowState } from './window-state';
import { SettingsStore, sanitizeSettingsPatch } from './app-settings';
import { LogFile, redact } from './log-file';
import { decodeFrame, reportHtml, type ReportDetail, type ReportRun } from './report';
import { randomUUID } from 'node:crypto';
import {
  IMAGE_FILE_FILTERS,
  WORK_TIMEOUT_MS,
  imageMimeFor,
  isExportName,
  isWorkMethod,
  parseImageUrl,
  parsePreviewUrl,
  parseRange,
  videoMimeFor,
  sanitizeWorkParams,
} from './work-params';

const DEV_SERVER_URL = app.isPackaged ? undefined : process.env['VITE_DEV_SERVER_URL'];
const RENDERER_ROOT = path.join(app.getAppPath(), 'dist', 'renderer');
/** BIOTENSOR app icon (same mark as the website favicon), copied from 07-SHARED/brand-assets. */
const APP_ICON = path.join(
  app.getAppPath(),
  'assets',
  'icon',
  process.platform === 'win32' ? 'biotensor-app-icon.ico' : 'biotensor-app-icon-256.png',
);
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const READY_TIMEOUT_MS = 15_000;
const BACKGROUND = '#070E19'; // --bt-color-ink-950: no white flash before the UI paints

// Tests and side-by-side development use their own profile folder (never in an installed build).
const userDataOverride = app.isPackaged ? undefined : process.env['BT_FORGE_USER_DATA_DIR'];
if (userDataOverride) app.setPath('userData', path.resolve(userDataOverride));
const projectsDirOverride = app.isPackaged ? undefined : process.env['BT_FORGE_PROJECTS_DIR'];

// BT-04.01.16: every log line also goes to <userData>/logs (masked, 14 days).
const logFile = new LogFile(path.join(app.getPath('userData'), 'logs'));
function log(level: 'info' | 'warn' | 'error', event: string, extra: Record<string, unknown> = {}): void {
  console.error(JSON.stringify(redact({ ts: new Date().toISOString(), level, event, ...extra })));
  logFile.write({ level, event, ...extra });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
  },
  // Pictures of the open project for <img>; served from the project folder by main (BT-04.03).
  { scheme: 'bt-image', privileges: { standard: true, secure: true } },
  // The video picked for a model test, played back with the results on it (BT-04.06.11).
  { scheme: 'bt-video', privileges: { standard: true, secure: true, stream: true } },
]);

/** Videos the user picked for a model test, by one-time token; only these can be played. */
const testVideos = new Map<string, string>();

if (!app.requestSingleInstanceLock()) {
  // A second copy only brings the first one to the front (see 'second-instance').
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;
  /** BUG-02 P0: holds the main window open while the renderer has unsaved annotation edits. */
  let closeGuard: CloseGuard | null = null;
  let splash: BrowserWindow | null = null;
  let splashShownAt = 0;
  let revealed = false;
  let engine: EngineClient | null = null;
  let updater: Updater | null = null;
  const projectLocations = new ProjectLocations(); // where new Projects may be created
  const openableProjects = new ProjectLocations(); // Projects the user picked, created or opened

  const settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'));
  const settingsLoaded = settings.load();
  const defaultProjectsDir = (): string =>
    projectsDirOverride
      ? path.resolve(projectsDirOverride)
      : (settings.get().projectsFolder ?? path.join(app.getPath('documents'), DEFAULT_PROJECTS_FOLDER));
  const settingsView = (): SettingsView => ({
    settings: settings.get(),
    projectsFolder: defaultProjectsDir(),
  });

  const pageUrl = (page: 'index.html' | 'splash.html', query = ''): string =>
    DEV_SERVER_URL ? new URL(page + query, DEV_SERVER_URL).toString() : `${APP_ORIGIN}/${page}${query}`;

  function isTrustedSender(sender: WebContents, frameUrl: string | undefined): boolean {
    return (
      mainWindow !== null &&
      sender === mainWindow.webContents &&
      isTrustedRendererUrl(frameUrl ?? sender.getURL(), DEV_SERVER_URL)
    );
  }

  function serveAppProtocol(): void {
    protocol.handle(APP_SCHEME, async (request) => {
      const file = resolveAppRequest(request.url, RENDERER_ROOT);
      if (!file) return new Response('Not found', { status: 404 });
      try {
        const body = await fs.readFile(file);
        const headers: Record<string, string> = {
          'Content-Type': mimeTypeFor(file),
          'X-Content-Type-Options': 'nosniff',
        };
        if (file.endsWith('.html')) headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
        return new Response(body, { status: 200, headers });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
  }

  /**
   * bt-image://thumb|full/<id>: the engine host resolves the id to a file inside the open project.
   * bt-image://preview/<job>/<n>: a frame kept from a video test (BT-04.06.11).
   */
  function serveImageProtocol(): void {
    protocol.handle('bt-image', async (request) => {
      const parsed = parseImageUrl(request.url);
      const frame = parsed ? null : parsePreviewUrl(request.url);
      if ((!parsed && !frame) || !engine) return new Response('Not found', { status: 404 });
      const res = parsed
        ? await engine.call('dataset.imageFile', { id: parsed.id, kind: parsed.kind }, 10_000)
        : await engine.call('export.previewFile', { job_id: frame?.jobId, index: frame?.index }, 10_000);
      const file =
        res.ok && typeof (res.value as { path?: unknown }).path === 'string'
          ? (res.value as { path: string }).path
          : null;
      const mime = file ? imageMimeFor(file) : null;
      if (!file || !mime) return new Response('Not found', { status: 404 });
      try {
        const body = await net.fetch(pathToFileURL(file).toString());
        return new Response(body.body, {
          status: 200,
          headers: {
            'Content-Type': mime,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=3600',
          },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
  }

  /** bt-video://clip/<token>: the video the user picked for a model test, with Range support for seeking. */
  function serveVideoProtocol(): void {
    protocol.handle('bt-video', async (request) => {
      const m = /^bt-video:\/\/clip\/([0-9a-f-]{36})$/.exec(request.url);
      const file = m ? testVideos.get(m[1] ?? '') : undefined;
      const mime = file ? videoMimeFor(file) : null;
      if (!file || !mime) return new Response('Not found', { status: 404 });
      try {
        const size = (await fs.stat(file)).size;
        const range = parseRange(request.headers.get('Range'), size);
        if (range === 'invalid')
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${String(size)}` } });
        const [start, end] = range ?? [0, size - 1];
        const stream = createReadStream(file, { start, end });
        const headers: Record<string, string> = {
          'Content-Type': mime,
          'Content-Length': String(end - start + 1),
          'Accept-Ranges': 'bytes',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        };
        if (range) headers['Content-Range'] = `bytes ${String(start)}-${String(end)}/${String(size)}`;
        return new Response(Readable.toWeb(stream) as ReadableStream, { status: range ? 206 : 200, headers });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
  }

  /**
   * B-08: does the licence include `feature` now? Asked from the engine (the SDK's has(): a usable licence that
   * includes it), for the features this main process provides itself (the PDF report, the camera). No engine or no
   * answer = no.
   */
  async function licensed(feature: string): Promise<boolean> {
    if (!engine) return false;
    const res = await engine.call('license.status', {}, 15_000).catch(() => null);
    if (!res?.ok) return false;
    const features = (res.value as { features?: Record<string, unknown> } | null)?.features ?? {};
    return features[feature] === true;
  }
  const notLicensed = (feature: string): ForgeResult<never> => ({
    ok: false,
    error: { code: 'BT-ENG-2006', message: 'this licence does not include this feature', feature },
  });

  function hardenSession(): void {
    const ses = session.defaultSession;
    // BT-04.06.12: the camera (video only, never the microphone) for the app's own page; everything else is denied.
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const media = details as { mediaTypes?: string[] };
      const cameraOnly =
        permission === 'media' &&
        Array.isArray(media.mediaTypes) &&
        media.mediaTypes.length > 0 &&
        media.mediaTypes.every((t) => t === 'video');
      if (cameraOnly && isTrustedSender(wc, wc.getURL())) {
        // B-08: the live camera test is a licensed feature (forge.eval.live_camera), not only hidden in the UI
        void licensed('forge.eval.live_camera').then((ok) => {
          if (!ok) log('warn', 'permission_denied', { permission, reason: 'not_licensed' });
          callback(ok);
        });
        return;
      }
      log('warn', 'permission_denied', { permission });
      callback(false);
    });
    ses.setPermissionCheckHandler((wc, permission, _origin, details) => {
      const media = details as { mediaType?: string };
      return (
        permission === 'media' && media.mediaType === 'video' && !!wc && isTrustedSender(wc, wc.getURL())
      );
    });
    ses.setDevicePermissionHandler(() => false);
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) void shell.openExternal(url);
      else log('warn', 'window_open_blocked', { url: url.slice(0, 200) });
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedRendererUrl(url, DEV_SERVER_URL)) {
        event.preventDefault();
        log('warn', 'navigation_blocked', { url: url.slice(0, 200) });
      }
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedRendererUrl(url, DEV_SERVER_URL)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });

  function createSplash(): void {
    splash = new BrowserWindow({
      width: 640,
      height: 400,
      frame: false,
      resizable: false,
      movable: true,
      show: false,
      center: true,
      skipTaskbar: false,
      backgroundColor: BACKGROUND,
      title: 'BIOTENSOR Vision Forge',
      icon: APP_ICON,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
    });
    splash.once('ready-to-show', () => {
      splashShownAt = Date.now();
      splash?.show();
    });
    splash.on('closed', () => (splash = null));
    void splash.loadURL(pageUrl('splash.html', `?v=${encodeURIComponent(app.getVersion())}`));
  }

  async function createMainWindow(): Promise<void> {
    const saved = await loadWindowState();
    mainWindow = new BrowserWindow({
      width: DEFAULT_WINDOW.width,
      height: DEFAULT_WINDOW.height,
      center: true,
      useContentSize: true,
      minWidth: MIN_WINDOW.width,
      minHeight: MIN_WINDOW.height,
      show: false,
      backgroundColor: BACKGROUND,
      title: 'BIOTENSOR Vision Forge',
      icon: APP_ICON,
      autoHideMenuBar: true,
      webPreferences: {
        preload: PRELOAD,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        experimentalFeatures: false,
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    });
    const win = mainWindow;
    if (saved) win.setContentBounds(saved.bounds);
    if (saved?.maximized)
      win.once('show', () => {
        win.maximize();
      });
    const currentState = trackWindowState(win, saved?.bounds ?? null);

    // App zoom: Ctrl + / Ctrl − / Ctrl 0 and Ctrl + mouse wheel (there is no menu on Windows to do it).
    const zoomTo = (level: number): void => {
      if (!win.isDestroyed()) win.webContents.setZoomLevel(clampZoom(level));
    };
    win.webContents.on('did-finish-load', () => {
      zoomTo(saved?.zoom ?? 0);
    });
    win.webContents.on('before-input-event', (event, input) => {
      const action = zoomKey(input);
      if (!action) return;
      event.preventDefault();
      zoomTo(nextZoom(win.webContents.getZoomLevel(), action));
    });
    win.webContents.on('zoom-changed', (_e, direction) => {
      zoomTo(nextZoom(win.webContents.getZoomLevel(), direction === 'in' ? 'in' : 'out'));
    });

    // BUG-02 P0: every close path (window button, Alt+F4, menu Quit, updater) asks the renderer first, so
    // annotation edits the host has not confirmed are saved, or kept, or dropped only by an explicit choice.
    const guard = new CloseGuard({
      sendRequest: (id) => {
        if (win.isDestroyed() || win.webContents.isCrashed()) return false;
        win.webContents.send(IPC.closeRequested, id);
        return true;
      },
      closeWindow: () => {
        if (!win.isDestroyed()) win.close();
      },
      quitApp: () => {
        app.quit();
      },
      askNative: () =>
        win.isDestroyed()
          ? Promise.resolve(true)
          : askNativeClose((box) => dialog.showMessageBox(win, box), settings.get().language === 'en'),
      startTimer: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => {
          clearTimeout(t);
        };
      },
      log,
    });
    closeGuard = guard;
    // close / before-quit / unresponsive / reload / crash all go to the guard (close-guard.ts, unit tested)
    wireCloseGuard(guard, win, app, () => {
      saveWindowState(currentState());
    });
    win.on('closed', () => {
      mainWindow = null;
      closeGuard = null;
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      log('error', 'renderer_gone', { reason: details.reason, exitCode: details.exitCode });
      if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload();
    });
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error')
        log('error', 'renderer_console_error', { message: event.message.slice(0, 500) });
    });

    // Never stay on the splash: show the main window even if the UI did not report ready.
    setTimeout(() => {
      if (!revealed) {
        log('warn', 'renderer_ready_timeout', { ms: READY_TIMEOUT_MS });
        reveal();
      }
    }, READY_TIMEOUT_MS).unref();

    await win.loadURL(pageUrl('index.html'));
  }

  function reveal(): void {
    if (revealed || !mainWindow) return;
    revealed = true;
    const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - (splashShownAt || Date.now())));
    setTimeout(() => {
      mainWindow?.show();
      mainWindow?.focus();
      splash?.close();
    }, wait);
  }

  function registerIpc(): void {
    ipcMain.handle(IPC.getAppInfo, (event): AppInfo => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) throw new Error('forbidden');
      return {
        name: 'BIOTENSOR Vision Forge',
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        platform: process.platform,
        arch: process.arch,
        development: DEV_SERVER_URL !== undefined,
      };
    });
    ipcMain.handle(IPC.openExternal, async (event, url: unknown): Promise<boolean> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !isAllowedExternalUrl(url)) return false;
      await shell.openExternal(url as string);
      return true;
    });
    ipcMain.handle(
      IPC.licenseCall,
      async (event, method: unknown, params: unknown): Promise<ForgeResult<unknown>> => {
        const refused: ForgeResult<unknown> = {
          ok: false,
          error: { code: 'BT-ENG-0400', message: 'request refused' },
        };
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !isLicenseMethod(method))
          return refused;
        const clean = sanitizeLicenseParams(method, params);
        if (!clean || !engine) return refused;
        return engine.call(method, clean, LICENSE_TIMEOUT_MS[method]);
      },
    );
    ipcMain.handle(IPC.settingsGet, async (event): Promise<SettingsView | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return null;
      await settingsLoaded;
      return settingsView();
    });
    ipcMain.handle(IPC.settingsSet, async (event, raw: unknown): Promise<SettingsView | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return null;
      const patch = sanitizeSettingsPatch(raw);
      if (!patch) return null;
      await settingsLoaded;
      try {
        await settings.update(patch);
      } catch {
        log('warn', 'settings_save_failed');
        return null;
      }
      return settingsView();
    });
    ipcMain.handle(IPC.settingsChooseProjectsFolder, async (event): Promise<SettingsView | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow) return null;
      await settingsLoaded;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกโฟลเดอร์เริ่มต้นสำหรับ Project ใหม่',
        defaultPath: defaultProjectsDir(),
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      });
      const folder = picked.filePaths[0];
      if (picked.canceled || !folder) return null;
      try {
        await settings.update({ projectsFolder: folder });
      } catch {
        log('warn', 'settings_save_failed');
        return null;
      }
      return settingsView();
    });
    ipcMain.handle(IPC.logsRecent, async (event): Promise<string[]> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return [];
      try {
        return await logFile.recent(200);
      } catch {
        return [];
      }
    });
    ipcMain.handle(IPC.logsOpenFolder, async (event): Promise<boolean> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return false;
      await fs.mkdir(logFile.dir, { recursive: true }).catch(() => undefined);
      return (await shell.openPath(logFile.dir)) === '';
    });
    ipcMain.handle(IPC.logsExport, async (event): Promise<boolean> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow) return false;
      const stamp = new Date().toISOString().slice(0, 10);
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: 'Export Log สำหรับฝ่ายสนับสนุน',
        defaultPath: path.join(app.getPath('documents'), `vision-forge-log-${stamp}.txt`),
        filters: [{ name: 'Text', extensions: ['txt'] }],
        properties: ['dontAddToRecent'],
      });
      if (picked.canceled || !picked.filePath) return false;
      try {
        await logFile.exportTo(
          picked.filePath,
          `BIOTENSOR Vision Forge ${app.getVersion()} · ${process.platform} ${process.arch} · ${new Date().toISOString()}`,
        );
        return true;
      } catch {
        log('warn', 'log_export_failed');
        return false;
      }
    });
    ipcMain.handle(IPC.hardwareSaveReport, async (event, text: unknown): Promise<boolean> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow) return false;
      if (typeof text !== 'string' || text.length === 0 || text.length > 256 * 1024) return false;
      const stamp = new Date().toISOString().slice(0, 10);
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: 'บันทึก Hardware Compatibility Report',
        defaultPath: path.join(app.getPath('documents'), `vision-forge-hardware-${stamp}.txt`),
        filters: [{ name: 'Text', extensions: ['txt'] }],
        properties: ['dontAddToRecent'],
      });
      if (picked.canceled || !picked.filePath) return false;
      try {
        await fs.writeFile(picked.filePath, text, { encoding: 'utf8' });
        return true;
      } catch {
        log('warn', 'hardware_report_failed');
        return false;
      }
    });
    ipcMain.handle(IPC.projectDefaultLocation, async (event): Promise<ForgeResult<string>> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url))
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      const folder = defaultProjectsDir();
      try {
        await fs.mkdir(folder, { recursive: true });
      } catch {
        log('warn', 'projects_folder_unavailable');
        return { ok: false, error: { code: 'BT-ENG-2003', message: 'default projects folder unavailable' } };
      }
      return { ok: true, value: projectLocations.allow(folder) };
    });
    ipcMain.handle(IPC.projectChooseLocation, async (event): Promise<string | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow) return null;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกโฟลเดอร์สำหรับเก็บ Project',
        defaultPath: defaultProjectsDir(),
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      });
      const folder = picked.filePaths[0];
      if (picked.canceled || !folder) return null;
      return projectLocations.allow(folder);
    });
    ipcMain.handle(IPC.projectCreate, async (event, request: unknown): Promise<ForgeResult<unknown>> => {
      const clean = isTrustedSender(event.sender, event.senderFrame?.url)
        ? sanitizeCreateProject(request, projectLocations)
        : null;
      if (!clean || !engine) {
        log('warn', 'project_create_refused');
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      }
      const res = await engine.call('project.create', { ...clean }, PROJECT_CREATE_TIMEOUT_MS);
      const created = res.ok ? projectPathOf(res.value) : null;
      if (created) openableProjects.allow(created);
      return res;
    });
    ipcMain.handle(IPC.projectChooseProject, async (event): Promise<string | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow) return null;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกโฟลเดอร์ Project ที่จะเปิด',
        defaultPath: defaultProjectsDir(),
        properties: ['openDirectory', 'dontAddToRecent'],
      });
      const folder = picked.filePaths[0];
      if (picked.canceled || !folder) return null;
      return openableProjects.allow(folder);
    });
    ipcMain.handle(IPC.projectOpen, async (event, raw: unknown): Promise<ForgeResult<unknown>> => {
      const folder = isTrustedSender(event.sender, event.senderFrame?.url)
        ? sanitizeOpenProject(raw, openableProjects)
        : null;
      if (!folder || !engine) {
        log('warn', 'project_open_refused');
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      }
      return engine.call('project.open', { path: folder }, PROJECT_OPEN_TIMEOUT_MS);
    });
    ipcMain.handle(IPC.projectClose, async (event): Promise<ForgeResult<unknown>> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      return engine.call('project.close', {}, PROJECT_CREATE_TIMEOUT_MS);
    });
    ipcMain.handle(IPC.projectCurrent, async (event): Promise<ForgeResult<unknown>> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      const res = await engine.call('project.current', {}, PROJECT_CREATE_TIMEOUT_MS);
      const open = res.ok ? projectPathOf(res.value) : null;
      if (open) openableProjects.allow(open);
      return res;
    });
    ipcMain.handle(IPC.projectRecent, async (event): Promise<ForgeResult<unknown>> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      const res = await engine.call('project.recent', {}, PROJECT_CREATE_TIMEOUT_MS);
      if (res.ok) for (const p of recentPathsOf(res.value)) openableProjects.allow(p);
      return res;
    });
    ipcMain.handle(IPC.projectForgetRecent, async (event, raw: unknown): Promise<ForgeResult<unknown>> => {
      const folder = isTrustedSender(event.sender, event.senderFrame?.url)
        ? sanitizeOpenProject(raw, openableProjects)
        : null;
      if (!folder || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      return engine.call('project.forgetRecent', { path: folder }, PROJECT_CREATE_TIMEOUT_MS);
    });
    ipcMain.handle(IPC.projectSettings, async (event): Promise<ForgeResult<unknown>> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      // Counting files in a large Project can take a while
      return engine.call('project.settings', {}, PROJECT_OPEN_TIMEOUT_MS);
    });
    ipcMain.handle(IPC.projectRollbackUpgrade, async (event): Promise<ForgeResult<unknown>> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      return engine.call('project.rollbackUpgrade', {}, PROJECT_OPEN_TIMEOUT_MS);
    });
    ipcMain.handle(IPC.projectUpdate, async (event, raw: unknown): Promise<ForgeResult<unknown>> => {
      const changes = isTrustedSender(event.sender, event.senderFrame?.url)
        ? sanitizeProjectUpdate(raw)
        : null;
      if (!changes || !engine)
        return { ok: false, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      return engine.call('project.update', { ...changes }, PROJECT_CREATE_TIMEOUT_MS);
    });
    // BT-04.01.09: the project file and the target folder come from system dialogs
    ipcMain.handle(IPC.projectImport, async (event): Promise<ForgeResult<unknown> | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
      const file = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกไฟล์ Project (.zip) ที่จะนำเข้า',
        defaultPath: app.getPath('documents'),
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: 'Vision Forge Project', extensions: ['zip'] }],
      });
      const archive = file.filePaths[0];
      if (file.canceled || !archive) return null;
      const where = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกโฟลเดอร์ที่จะวาง Project ที่นำเข้า',
        defaultPath: defaultProjectsDir(),
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      });
      const location = where.filePaths[0];
      if (where.canceled || !location) return null;
      return engine.call('project.import', { archive, location }, PROJECT_OPEN_TIMEOUT_MS);
    });
    ipcMain.handle(IPC.projectImported, async (event, jobId: unknown): Promise<ForgeResult<unknown>> => {
      const refused = { ok: false as const, error: { code: 'BT-ENG-0400', message: 'request refused' } };
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine) return refused;
      const clean = sanitizeWorkParams('job.get', { id: jobId });
      if (!clean) return refused;
      const res = await engine.call('job.get', clean, 10_000);
      if (!res.ok) return res;
      const job = res.value as { kind?: unknown; status?: unknown; result?: unknown };
      const folder =
        job.kind === 'project_import' && job.status === 'completed' ? projectPathOf(job.result) : null;
      if (!folder) return refused;
      openableProjects.allow(folder);
      return { ok: true, value: folder };
    });
    // BT-04.01.08: the backup folder comes from the system dialog, never from the page
    ipcMain.handle(IPC.projectBackup, async (event): Promise<ForgeResult<unknown> | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกโฟลเดอร์สำหรับเก็บไฟล์สำรอง Project',
        defaultPath: app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      });
      const folder = picked.filePaths[0];
      if (picked.canceled || !folder) return null;
      return engine.call('project.backup', { destination: folder }, PROJECT_CREATE_TIMEOUT_MS);
    });
    ipcMain.handle(
      IPC.workCall,
      async (event, method: unknown, params: unknown): Promise<ForgeResult<unknown>> => {
        const refused: ForgeResult<unknown> = {
          ok: false,
          error: { code: 'BT-ENG-0400', message: 'request refused' },
        };
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !isWorkMethod(method)) return refused;
        const clean = sanitizeWorkParams(method, params);
        if (!clean || !engine) return refused;
        return engine.call(method, clean, WORK_TIMEOUT_MS[method]);
      },
    );
    ipcMain.handle(IPC.workImport, async (event, kind: unknown): Promise<ForgeResult<unknown> | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
      if (kind !== 'files' && kind !== 'folder') return null;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: kind === 'files' ? 'เลือกรูปภาพที่จะนำเข้า' : 'เลือกโฟลเดอร์รูปภาพที่จะนำเข้า',
        properties:
          kind === 'files'
            ? ['openFile', 'multiSelections', 'dontAddToRecent']
            : ['openDirectory', 'dontAddToRecent'],
        ...(kind === 'files' ? { filters: IMAGE_FILE_FILTERS } : {}),
      });
      if (picked.canceled || picked.filePaths.length === 0) return null;
      return engine.call('dataset.import', { paths: picked.filePaths.slice(0, 10_000) }, 30_000);
    });
    ipcMain.handle(IPC.workPredict, async (event, name: unknown): Promise<ForgeResult<unknown> | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
      if (!isExportName(name)) return null;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกรูปภาพสำหรับทดสอบโมเดล',
        properties: ['openFile', 'dontAddToRecent'],
        filters: IMAGE_FILE_FILTERS,
      });
      const file = picked.filePaths[0];
      if (picked.canceled || !file) return null;
      const res = await engine.call('export.predict', { name, image: file }, 30_000);
      // A small preview of the tested picture stays in this app (data: URL); nothing leaves the computer.
      return res.ok ? { ok: true, value: { ...(res.value as object), preview: picturePreview(file) } } : res;
    });
    ipcMain.handle(
      IPC.workImportVideo,
      async (event, opts: unknown): Promise<ForgeResult<unknown> | null> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
        const o = (opts ?? {}) as { every_seconds?: unknown; max_frames?: unknown };
        const every = o.every_seconds;
        const max = o.max_frames;
        if (typeof every !== 'number' || !Number.isFinite(every) || every < 0.04 || every > 3600) return null;
        if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 5000) return null;
        const picked = await dialog.showOpenDialog(mainWindow, {
          title: 'เลือกวิดีโอที่จะดึงเฟรม',
          properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
          filters: [{ name: 'Video', extensions: ['mp4', 'avi', 'mov', 'mkv', 'wmv', 'm4v', 'webm'] }],
        });
        if (picked.canceled || picked.filePaths.length === 0) return null;
        return engine.call(
          'dataset.importVideo',
          { paths: picked.filePaths.slice(0, 100), every_seconds: every, max_frames: max },
          30_000,
        );
      },
    );
    ipcMain.handle(
      IPC.workImportAnnotations,
      async (event, format: unknown): Promise<ForgeResult<unknown> | null> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
        if (format !== 'imagefolder' && format !== 'yolo' && format !== 'coco' && format !== 'voc')
          return null;
        const picked = await dialog.showOpenDialog(mainWindow, {
          title:
            format === 'coco'
              ? 'เลือกไฟล์ COCO (.json) ที่อยู่ในโฟลเดอร์เดียวกับรูป'
              : 'เลือกโฟลเดอร์ Dataset ที่มีรูปและ Annotation',
          properties:
            format === 'coco' ? ['openFile', 'dontAddToRecent'] : ['openDirectory', 'dontAddToRecent'],
          ...(format === 'coco' ? { filters: [{ name: 'COCO JSON', extensions: ['json'] }] } : {}),
        });
        const target = picked.filePaths[0];
        if (picked.canceled || !target) return null;
        return engine.call('dataset.importAnnotations', { format, path: target }, 30_000);
      },
    );
    ipcMain.handle(
      IPC.workExportDataset,
      async (event, versionId: unknown): Promise<ForgeResult<unknown> | null> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
        if (
          versionId !== null &&
          (typeof versionId !== 'number' || !Number.isInteger(versionId) || versionId < 1)
        )
          return null;
        const picked = await dialog.showOpenDialog(mainWindow, {
          title: 'เลือกโฟลเดอร์ปลายทางสำหรับ Export Dataset',
          properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
        });
        const dest = picked.filePaths[0];
        if (picked.canceled || !dest) return null;
        return engine.call(
          'dataset.export',
          versionId === null ? { dest } : { dest, version_id: versionId },
          30_000,
        );
      },
    );
    ipcMain.handle(
      IPC.workPredictVideo,
      async (event, name: unknown, opts: unknown): Promise<ForgeResult<unknown> | null> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
        const o = (opts ?? {}) as { frames?: unknown; threshold?: unknown; seconds?: unknown };
        const frames = o.frames;
        const threshold = o.threshold;
        const seconds = o.seconds ?? null;
        if (
          seconds !== null &&
          (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > 600)
        )
          return null;
        if (!isExportName(name)) return null;
        if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 1 || frames > 300)
          return null;
        if (
          typeof threshold !== 'number' ||
          !Number.isFinite(threshold) ||
          threshold < 0.05 ||
          threshold > 0.99
        )
          return null;
        const picked = await dialog.showOpenDialog(mainWindow, {
          title: 'เลือกวิดีโอสำหรับทดสอบโมเดล',
          properties: ['openFile', 'dontAddToRecent'],
          filters: [{ name: 'Video', extensions: ['mp4', 'avi', 'mov', 'mkv', 'wmv', 'm4v', 'webm'] }],
        });
        const file = picked.filePaths[0];
        if (picked.canceled || !file) return null;
        const res = await engine.call(
          'export.predictVideo',
          { name, video: file, frames, threshold, ...(seconds ? { seconds } : {}) },
          30_000,
        );
        if (!res.ok) return res;
        if (testVideos.size >= 20) testVideos.delete(testVideos.keys().next().value as string);
        const token = randomUUID();
        testVideos.set(token, file);
        return { ok: true, value: { ...(res.value as object), preview: `bt-video://clip/${token}` } };
      },
    );
    // Camera frames are written to the app's temp folder only for the engine to read, then removed.
    const frameDir = path.join(app.getPath('temp'), 'biotensor-forge-camera');
    const cleanFrames = async (maxAgeMs: number) => {
      const now = Date.now();
      for (const f of await fs.readdir(frameDir).catch(() => [] as string[])) {
        const p = path.join(frameDir, f);
        const st = await fs.stat(p).catch(() => null);
        if (st && now - st.mtimeMs > maxAgeMs) await fs.rm(p, { force: true }).catch(() => undefined);
      }
    };
    app.on('will-quit', () => {
      void fs.rm(frameDir, { recursive: true, force: true }).catch(() => undefined);
    });
    ipcMain.handle(
      IPC.workPredictFrame,
      async (event, name: unknown, dataUrl: unknown): Promise<ForgeResult<unknown> | null> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine) return null;
        if (!isExportName(name)) return null;
        const frame = decodeFrame(dataUrl);
        if (!frame) return { ok: false, error: { code: 'BT-ENG-0400', message: 'not a camera frame' } };
        await fs.mkdir(frameDir, { recursive: true });
        await cleanFrames(60_000);
        const file = path.join(frameDir, `${randomUUID()}.${frame.ext}`);
        await fs.writeFile(file, frame.bytes);
        // camera: true makes the engine check forge.eval.live_camera (B-08)
        return engine.call('export.predict', { name, image: file, camera: true }, 30_000);
      },
    );
    ipcMain.handle(IPC.workReportPdf, async (event, runId: unknown): Promise<ForgeResult<unknown> | null> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
      if (typeof runId !== 'number' || !Number.isInteger(runId) || runId < 1) return null;
      if (!(await licensed('forge.eval.pdf_report'))) return notLicensed('forge.eval.pdf_report'); // B-08
      const [runs, detail, current] = await Promise.all([
        engine.call('train.runs', {}, 30_000),
        engine.call('train.run', { run_id: runId }, 30_000),
        engine.call('project.current', {}, 30_000),
      ]);
      if (!runs.ok) return runs;
      if (!detail.ok) return detail;
      const run = ((runs.value as { runs?: ReportRun[] }).runs ?? []).find((r) => r.id === runId);
      if (!run) return { ok: false, error: { code: 'BT-ENG-2204', message: 'no such training run' } };
      const projectName =
        current.ok && current.value && typeof (current.value as { name?: unknown }).name === 'string'
          ? (current.value as { name: string }).name
          : 'Vision Forge project';
      const stamp = new Date().toISOString().slice(0, 10);
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: 'บันทึกรายงานผลการประเมินโมเดล (PDF)',
        defaultPath: path.join(app.getPath('documents'), `evaluation-run-${String(runId)}-${stamp}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
        properties: ['dontAddToRecent'],
      });
      if (picked.canceled || !picked.filePath) return null;
      const html = reportHtml(run, detail.value as ReportDetail, projectName, new Date());
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          javascript: false,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: 'bt-report', // in-memory session of its own: the request filter below touches nothing else
        },
      });
      try {
        win.webContents.session.webRequest.onBeforeRequest((d, cb) => {
          cb({ cancel: !d.url.startsWith('data:') });
        });
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
        await fs.writeFile(picked.filePath, pdf);
        return { ok: true, value: { file: path.basename(picked.filePath) } };
      } catch {
        log('warn', 'report_pdf_failed');
        return { ok: false, error: { code: 'BT-ENG-2113', message: 'the report could not be saved' } };
      } finally {
        win.destroy();
      }
    });
    ipcMain.handle(
      IPC.workWorkflowRunFolder,
      async (event, raw: unknown): Promise<ForgeResult<unknown> | null> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
        const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
        const params = sanitizeWorkParams('workflow.run', {
          graph: r['graph'],
          ...(r['name'] !== undefined ? { name: r['name'] } : {}),
          ...(r['debug'] !== undefined ? { debug: r['debug'] } : {}),
        });
        if (!params) return null;
        const picked = await dialog.showOpenDialog(mainWindow, {
          title: 'เลือกโฟลเดอร์รูปภาพที่จะประมวลผลด้วย Workflow',
          properties: ['openDirectory', 'dontAddToRecent'],
        });
        const folder = picked.filePaths[0];
        if (picked.canceled || !folder) return null;
        return engine.call('workflow.run', { ...params, folder }, 30_000);
      },
    );
    ipcMain.handle(IPC.aiInstallOffline, async (event): Promise<ForgeResult<unknown> | null> => {
      // BT-06.03.09: the folder path comes from the system dialog here, never from the renderer.
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !mainWindow || !engine) return null;
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'เลือกโฟลเดอร์ชุดติดตั้ง AI Engine แบบออฟไลน์ (มีไฟล์ offline-pack.json)',
        properties: ['openDirectory', 'dontAddToRecent'],
      });
      const folder = picked.filePaths[0];
      if (picked.canceled || !folder) return null;
      return engine.call('ai.install', { offline_pack: folder }, 30_000);
    });
    ipcMain.handle(IPC.workReveal, async (event, name: unknown): Promise<boolean> => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url) || !engine || !isExportName(name))
        return false;
      const res = await engine.call('export.path', { name }, 10_000);
      const folder =
        res.ok && typeof (res.value as { path?: unknown }).path === 'string'
          ? (res.value as { path: string }).path
          : null;
      if (!folder) return false;
      return (await shell.openPath(folder)) === '';
    });
    // BT-06.03.10–12 auto update: the page only asks; the source, keys and files stay in main.
    const updateCall = (
      channel: string,
      run: (u: Updater, arg: unknown) => Promise<UpdateStatus> | UpdateStatus,
    ): void => {
      ipcMain.handle(channel, async (event, arg: unknown): Promise<UpdateStatus> => {
        if (!isTrustedSender(event.sender, event.senderFrame?.url)) throw new Error('forbidden');
        if (!updater) throw new Error('not ready');
        return run(updater, arg);
      });
    };
    updateCall(IPC.updateStatus, (u) => u.status());
    updateCall(IPC.updateCheck, (u) => u.check(true));
    updateCall(IPC.updateDownload, (u, kind) => u.download(kind === 'rollback' ? 'rollback' : 'update'));
    updateCall(IPC.updateInstall, (u) => u.install());
    updateCall(IPC.updateCancel, (u) => {
      u.cancel();
      return u.status();
    });
    ipcMain.on(IPC.rendererReady, (event) => {
      if (isTrustedSender(event.sender, event.senderFrame?.url)) reveal();
    });
    ipcMain.on(IPC.closeGuardReady, (event) => {
      if (isTrustedSender(event.sender, event.senderFrame?.url)) closeGuard?.arm();
    });
    ipcMain.on(IPC.closeAnswer, (event, raw: unknown) => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return;
      const answer = parseCloseAnswer(raw);
      if (answer) closeGuard?.answer(answer.id, answer.answer, answer.pictures);
    });
  }

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('will-quit', () => {
    engine?.stop();
  });

  function createEngine(): EngineClient {
    const plan = resolveEngineLaunch(
      {
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        platform: process.platform,
        env: process.env,
        exists: existsSync,
      },
      app.getPath('userData'),
      app.getVersion(),
    );
    if (!plan) log('warn', 'engine_not_bundled');
    else log('info', 'engine_plan', { config: path.basename(plan.configPath) });
    return new EngineClient(plan, spawn, log);
  }

  async function createUpdater(): Promise<Updater> {
    const configPath = resolveConfigPath({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      platform: process.platform,
      env: process.env,
      exists: existsSync,
    });
    let doc: unknown;
    try {
      doc = JSON.parse(await fs.readFile(configPath, 'utf8'));
    } catch {
      doc = null;
    }
    // Plain http to this computer is accepted only in development / tests; signatures are required always.
    const allowLoopback = !app.isPackaged;
    // Updates are Windows installers (BT-06.03.10). The macOS preview (BT-06.03.16) has no update channel yet:
    // it reports "not configured" instead of downloading an .exe it cannot run.
    const config = process.platform === 'win32' ? parseUpdateConfig(doc, allowLoopback) : null;
    if (!config) log('info', 'update_not_configured');
    const u = new Updater({
      config,
      product: 'vision-forge',
      currentVersion: app.getVersion(),
      dir: path.join(app.getPath('userData'), 'updates'),
      fetch: (url, init) => net.fetch(url, init),
      allowLoopback,
      launchInstaller: (file, args) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(file, [...args], { detached: true, stdio: 'ignore', windowsHide: true });
          child.once('error', reject);
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        }),
      // BUG-02: the installer starts only after the close guard allowed the app to close (unsaved annotation
      // edits saved, or the user chose to exit without saving); a cancelled close starts nothing.
      prepareQuit: () => closeGuard?.prepareQuit() ?? Promise.resolve(true),
      abortQuit: () => {
        closeGuard?.abortQuit();
      },
      quit: () => {
        app.quit();
      },
      log: (level, event, extra) => {
        log(level, event, extra ?? {});
      },
    });
    await u.init();
    // Installed builds look for a new version 30 s after start and once a day, and download it in the
    // background; installing always waits for the user (a training run may be going on).
    if (config && app.isPackaged) {
      const tick = (): void => {
        void u.check(true);
      };
      setTimeout(tick, 30_000).unref();
      setInterval(tick, 24 * 60 * 60 * 1000).unref();
    }
    return u;
  }

  void app.whenReady().then(async () => {
    logFile.prune();
    log('info', 'app_started', { version: app.getVersion(), packaged: app.isPackaged });
    // No menu bar on Windows. macOS needs the app and Edit menus: without them Cmd+Q, Cmd+C and Cmd+V do nothing.
    if (app.isPackaged || !DEV_SERVER_URL)
      Menu.setApplicationMenu(
        process.platform === 'darwin'
          ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }])
          : null,
      );
    hardenSession();
    serveAppProtocol();
    serveImageProtocol();
    serveVideoProtocol();
    engine = createEngine();
    updater = await createUpdater();
    registerIpc();
    createSplash();
    await createMainWindow();
    log('info', 'app_started', { version: app.getVersion(), host: APP_HOST });
  });
}

/** Picture preview for the model test: up to 640 px wide, plus the original size so result boxes line up.
 *  null when Electron cannot decode the format (e.g. some TIFF / WebP files). */
function picturePreview(file: string): { url: string; width: number; height: number } | null {
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const small = width > 640 ? img.resize({ width: 640, quality: 'good' }) : img;
  return { url: small.toDataURL(), width, height };
}
