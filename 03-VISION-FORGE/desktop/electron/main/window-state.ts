import { mkdirSync, promises as fs, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { app, screen, type BrowserWindow } from 'electron';
import { restoreWindowState, type Rect, type WindowState } from './policy';

function stateFile(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

export async function loadWindowState(): Promise<WindowState | null> {
  try {
    const raw = JSON.parse(await fs.readFile(stateFile(), 'utf8')) as unknown;
    return restoreWindowState(
      raw,
      screen.getAllDisplays().map((d) => d.workArea),
    );
  } catch {
    return null; // missing or damaged file: use the default size
  }
}

/**
 * Keeps the content bounds of the window in its normal (not maximized / minimized) state.
 * Content bounds are saved and restored with the symmetric pair getContentBounds / setContentBounds: the outer
 * bounds on Windows include an invisible resize border, which made the window grow on every launch.
 */
export function trackWindowState(win: BrowserWindow, restored: Rect | null): () => WindowState {
  // Start from the saved value and change it only when the user moves or resizes the window after it is shown.
  // Re-reading the size at fractional display scaling (125 %, 150 %) rounds by a pixel, which would otherwise
  // grow the window a little on every launch.
  let normal: Rect = restored ?? win.getContentBounds();
  const update = (): void => {
    if (!win.isDestroyed() && !win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) {
      normal = win.getContentBounds();
    }
  };
  win.once('show', () => {
    win.on('resize', update);
    win.on('move', update);
  });
  return () => ({
    bounds: normal,
    maximized: !win.isDestroyed() && win.isMaximized(),
    zoom: win.isDestroyed() ? 0 : win.webContents.getZoomLevel(),
  });
}

/**
 * Synchronous on purpose: it runs in the window 'close' handler and must finish before the process exits.
 * Written to a temp file then renamed, so a crash during save cannot leave a half-written file.
 */
export function saveWindowState(state: WindowState): void {
  const file = stateFile();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(state), 'utf8');
    renameSync(tmp, file);
  } catch (err) {
    console.error(JSON.stringify({ level: 'warn', event: 'window_state_save_failed', error: String(err) }));
  }
}
