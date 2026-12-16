/**
 * BIOTENSOR Vision Runtime Player: Electron main process (BT-05, Runtime Player).
 *
 * Security model (same as Vision Forge): sandboxed page without Node.js, served from app://runtime with a strict
 * CSP; every navigation, new window and permission is refused; IPC is accepted only from our own page; the page
 * never sends file paths (they come from this process's dialogs). Everything runs locally: the only network use is
 * the licence (Runtime Pro) and, when the user asks for it, the GPU pack download, both done by the Python host.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, appendFileSync, promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  protocol,
  session,
  shell,
  type WebContents,
} from 'electron';
import { IPC, type Action, type Result } from '../../shared/ipc';
import { HostClient } from './host';
import { dataDir, resolveHostLaunch } from './launch';
import {
  DEFAULT_TIMEOUT,
  MODEL_FILTERS,
  PICTURE_FILTERS,
  TIMEOUTS,
  VIDEO_FILTERS,
  isDirectMethod,
  sanitizeAction,
  sanitizeDirect,
} from './params';
import {
  APP_HOST,
  APP_ORIGIN,
  APP_SCHEME,
  CONTENT_SECURITY_POLICY,
  DEFAULT_WINDOW,
  MIN_WINDOW,
  isAllowedExternalUrl,
  isTrustedRendererUrl,
  mimeTypeFor,
  resolveAppRequest,
} from './policy';

const DEV_SERVER_URL = app.isPackaged ? undefined : process.env['VITE_DEV_SERVER_URL'];
const RENDERER_ROOT = path.join(app.getAppPath(), 'dist', 'renderer');
const APP_ICON = path.join(
  app.getAppPath(),
  'assets',
  'icon',
  process.platform === 'win32' ? 'biotensor-app-icon.ico' : 'biotensor-app-icon-256.png',
);
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const BACKGROUND = '#070E19';

const userDataOverride = app.isPackaged ? undefined : process.env['BT_RUNTIME_USER_DATA_DIR'];
if (userDataOverride) app.setPath('userData', path.resolve(userDataOverride));

const LOG_DIR = path.join(app.getPath('userData'), 'logs');
function log(level: 'info' | 'warn' | 'error', event: string, extra: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...extra });
  console.error(line);
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(path.join(LOG_DIR, `player-${new Date().toISOString().slice(0, 10)}.log`), line + '\n');
  } catch {
    /* logging must never stop the app */
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;
  const launch = resolveHostLaunch({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    platform: process.platform,
    env: process.env,
    homedir: os.homedir(),
    exists: existsSync,
  });
  const host = new HostClient(launch, spawn, log, (method, params) => {
    mainWindow?.webContents.send(IPC.event, { method, params });
  });
  let lastFolder = app.getPath('pictures');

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

  function hardenSession(): void {
    const ses = session.defaultSession;
    // Cameras are opened by the Python host (OpenCV), never by the page: every permission is refused.
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      log('warn', 'permission_denied', { permission });
      callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedRendererUrl(url, DEV_SERVER_URL)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedRendererUrl(url, DEV_SERVER_URL)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });

  function createWindow(): void {
    mainWindow = new BrowserWindow({
      ...DEFAULT_WINDOW,
      minWidth: MIN_WINDOW.width,
      minHeight: MIN_WINDOW.height,
      show: false,
      backgroundColor: BACKGROUND,
      title: 'BIOTENSOR Vision Runtime',
      icon: APP_ICON,
      webPreferences: {
        preload: PRELOAD,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    });
    mainWindow.once('ready-to-show', () => mainWindow?.show());
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    void mainWindow.loadURL(DEV_SERVER_URL ? DEV_SERVER_URL : `${APP_ORIGIN}/index.html`);
  }

  async function pick(kind: 'model' | 'picture' | 'folder' | 'video'): Promise<string | null> {
    if (!mainWindow) return null;
    const r = await dialog.showOpenDialog(mainWindow, {
      defaultPath: lastFolder,
      properties: kind === 'folder' ? ['openDirectory'] : ['openFile'],
      filters:
        kind === 'model'
          ? MODEL_FILTERS
          : kind === 'picture'
            ? PICTURE_FILTERS
            : kind === 'video'
              ? VIDEO_FILTERS
              : [],
    });
    const file = r.canceled ? undefined : r.filePaths[0];
    if (!file) return null;
    lastFolder = kind === 'folder' ? file : path.dirname(file);
    return file;
  }

  async function pickSave(
    name: string,
    filters: { name: string; extensions: string[] }[],
  ): Promise<string | null> {
    if (!mainWindow) return null;
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(lastFolder, name), filters });
    if (r.canceled || !r.filePath) return null;
    lastFolder = path.dirname(r.filePath);
    return r.filePath;
  }

  const stamp = (): string => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const callHost = (method: string, params: Record<string, unknown>): Promise<Result<unknown>> =>
    host.call(method, params, TIMEOUTS[method] ?? DEFAULT_TIMEOUT);

  async function runAction(a: Action): Promise<Result<unknown> | { ok: false; cancelled: true }> {
    const cancelled = { ok: false as const, cancelled: true as const };
    switch (a.type) {
      case 'openModel': {
        const file = await pick('model');
        return file ? callHost('model.open', { path: file, device: a.device }) : cancelled;
      }
      case 'inferImage': {
        const file = await pick('picture');
        return file ? callHost('infer.image', { path: file }) : cancelled;
      }
      case 'startFolder': {
        const dir = await pick('folder');
        return dir ? callHost('stream.start', { kind: 'folder', path: dir, every: a.every }) : cancelled;
      }
      case 'startVideo': {
        const file = await pick('video');
        return file ? callHost('stream.start', { kind: 'video', path: file, every: a.every }) : cancelled;
      }
      case 'startWebcam':
        return callHost('stream.start', { kind: 'webcam', index: a.index, every: a.every });
      case 'startRtsp':
        // the address goes to the host only; it is never logged here (it may hold a password)
        return callHost('stream.start', { kind: 'rtsp', url: a.url, every: a.every });
      case 'exportResults': {
        const file = await pickSave(
          `results-${stamp()}.${a.format}`,
          a.format === 'csv'
            ? [{ name: 'CSV', extensions: ['csv'] }]
            : [{ name: 'JSON', extensions: ['json'] }],
        );
        return file
          ? callHost('session.export', { path: file, format: a.format, threshold: a.threshold })
          : cancelled;
      }
      case 'saveImage': {
        const file = await pickSave(`result-${stamp()}.jpg`, [
          { name: 'JPEG', extensions: ['jpg'] },
          { name: 'PNG', extensions: ['png'] },
        ]);
        return file ? callHost('result.save_image', { path: file, threshold: a.threshold }) : cancelled;
      }
      case 'restartHost': {
        const ok = await host.restart();
        return ok
          ? { ok: true, value: { restarted: true } }
          : { ok: false, error: { code: 'BT-RUN-0001', message: 'The Runtime engine could not start.' } };
      }
    }
  }

  function registerIpc(): void {
    ipcMain.handle(IPC.call, async (event, method: unknown, params: unknown) => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return null;
      if (!isDirectMethod(method))
        return { ok: false, error: { code: 'BT-RUN-0306', message: 'Not allowed.' } };
      const clean = sanitizeDirect(method, params);
      if (!clean) return { ok: false, error: { code: 'BT-RUN-0306', message: 'Invalid request.' } };
      return callHost(method, clean);
    });
    ipcMain.handle(IPC.action, async (event, raw: unknown) => {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) return null;
      const a = sanitizeAction(raw);
      if (!a) return { ok: false, error: { code: 'BT-RUN-0306', message: 'Invalid request.' } };
      return runAction(a);
    });
  }

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  let quitting = false;
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void host.stop().finally(() => {
      app.quit();
    });
  });

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    hardenSession();
    serveAppProtocol();
    registerIpc();
    log('info', 'start', {
      version: app.getVersion(),
      packaged: app.isPackaged,
      host: launch ? 'found' : 'missing',
      data: path.basename(dataDir({ env: process.env, homedir: os.homedir() })),
      app_host: APP_HOST,
    });
    createWindow();
  });
}
