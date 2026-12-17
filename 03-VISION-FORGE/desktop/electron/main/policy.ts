/**
 * Pure security and window policies (no Electron imports) so they can be unit tested.
 */
import * as path from 'node:path';

export const APP_SCHEME = 'app';
export const APP_HOST = 'forge';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/** Hosts the app may open in the system browser. Everything else is refused. */
export const EXTERNAL_HOST_ALLOWLIST: readonly string[] = ['biotensor.tech', 'www.biotensor.tech'];

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob: bt-image:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob: bt-video:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function isAllowedExternalUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  return EXTERNAL_HOST_ALLOWLIST.includes(url.hostname.toLowerCase());
}

/**
 * Maps an app:// request to a file inside `root`. Returns null for anything outside it
 * (path traversal, other hosts, encoded separators).
 */
export function resolveAppRequest(requestUrl: string, root: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, '.' + pathname);
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) return null;
  return target;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.map': 'application/json',
};

export function mimeTypeFor(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Is this renderer URL one of ours (the packaged app or, in development only, the dev server)? */
export function isTrustedRendererUrl(raw: string, devServerUrl: string | undefined): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === `${APP_SCHEME}:` && url.host === APP_HOST) return true;
  if (devServerUrl) {
    try {
      return url.origin === new URL(devServerUrl).origin;
    } catch {
      return false;
    }
  }
  return false;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds: Rect;
  maximized: boolean;
  /** Page zoom level (0 = 100 %), see ZOOM_LIMITS. */
  zoom?: number;
}

export const MIN_WINDOW = { width: 800, height: 560 } as const;

/** Ctrl + / Ctrl − / Ctrl 0 zoom the whole app; one level is 20 % (Chromium): -3 ≈ 58 %, +3 ≈ 173 %. */
export const ZOOM_LIMITS = { min: -3, max: 3, step: 0.5 } as const;

export type ZoomAction = 'in' | 'out' | 'reset';

/** The app zoom asked for by a key press (Ctrl / Cmd with + = − _ 0, also on the number pad), else null. */
export function zoomKey(input: {
  type: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  key: string;
  code: string;
}): ZoomAction | null {
  if (input.type !== 'keyDown' || input.alt || !(input.control || input.meta)) return null;
  if (input.key === '+' || input.key === '=' || input.code === 'NumpadAdd') return 'in';
  if (input.key === '-' || input.key === '_' || input.code === 'NumpadSubtract') return 'out';
  if (input.key === '0' || input.code === 'Numpad0') return 'reset';
  return null;
}

export function clampZoom(level: unknown): number {
  if (typeof level !== 'number' || !Number.isFinite(level)) return 0;
  return Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, level));
}

export function nextZoom(level: number, action: ZoomAction): number {
  if (action === 'reset') return 0;
  return clampZoom(clampZoom(level) + (action === 'in' ? ZOOM_LIMITS.step : -ZOOM_LIMITS.step));
}
export const DEFAULT_WINDOW = { width: 1440, height: 900 } as const;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Validates a saved window state against the current displays. A damaged file, a too-small window or a
 * window on a monitor that is no longer connected falls back to the default (centred) size.
 */
export function restoreWindowState(saved: unknown, workAreas: readonly Rect[]): WindowState | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const s = saved as {
    bounds?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
    maximized?: unknown;
  };
  const { x, y, width, height } = s.bounds ?? {};
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height))
    return null;
  const bounds: Rect = { x, y, width, height };
  if (bounds.width < MIN_WINDOW.width || bounds.height < MIN_WINDOW.height) return null;
  // At least a 200 x 100 px piece of the title bar area must be on a connected display.
  const visible = workAreas.some(
    (a) =>
      bounds.x + bounds.width - 200 >= a.x &&
      bounds.x + 200 <= a.x + a.width &&
      bounds.y >= a.y &&
      bounds.y + 100 <= a.y + a.height,
  );
  if (!visible) return null;
  return { bounds, maximized: s.maximized === true, zoom: clampZoom((saved as { zoom?: unknown }).zoom) };
}

export const SPLASH_MIN_MS = 600;
