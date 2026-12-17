/**
 * Checks what the page sends before anything reaches the host. Pure functions, unit tested.
 * The page is trusted only as far as its own UI: it may name a host method from DIRECT_METHODS with plain values,
 * or ask for an action; paths are never accepted from it.
 */
import { DIRECT_METHODS, type Action, type DirectMethod } from '../../shared/ipc';

export const TIMEOUTS: Record<string, number> = {
  hello: 30_000,
  'model.open': 900_000, // TensorRT EP builds its engine on the first open of a model (BT-05.01.03): minutes
  'infer.image': 120_000,
  'license.sign_in': 60_000,
  'license.activate': 60_000,
  'license.refresh': 60_000,
  'license.deactivate': 60_000,
  'camera.list': 60_000,
  'gpu.install': 3_600_000,
  'session.export': 120_000,
  'result.save_image': 60_000,
};
export const DEFAULT_TIMEOUT = 30_000;

const str = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');
const int = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

export function isDirectMethod(m: unknown): m is DirectMethod {
  return typeof m === 'string' && (DIRECT_METHODS as readonly string[]).includes(m);
}

/** Only the parameters each method needs, with types and sizes checked. Null = refuse. */
export function sanitizeDirect(method: DirectMethod, raw: unknown): Record<string, unknown> | null {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  switch (method) {
    case 'license.sign_in':
      return str(p['email'], 320) && str(p['password'], 1024)
        ? { email: p['email'], password: p['password'] }
        : null;
    case 'license.activate':
      if (!str(p['license_id'], 100)) return null;
      return str(p['label'], 100)
        ? { license_id: p['license_id'], label: p['label'] }
        : { license_id: p['license_id'] };
    default:
      return {};
  }
}

const isEvery = (v: unknown): v is number => int(v, 1, 1000);

export function sanitizeAction(raw: unknown): Action | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  switch (a['type']) {
    case 'openModel':
      return a['device'] === 'auto' || a['device'] === 'cpu' || a['device'] === 'gpu'
        ? { type: 'openModel', device: a['device'] }
        : null;
    case 'inferImage':
      return { type: 'inferImage' };
    case 'restartHost':
      return { type: 'restartHost' };
    case 'startFolder':
    case 'startVideo':
      return isEvery(a['every']) ? { type: a['type'], every: a['every'] } : null;
    case 'startWebcam':
      return int(a['index'], 0, 15) && isEvery(a['every'])
        ? { type: 'startWebcam', index: a['index'], every: a['every'] }
        : null;
    case 'startRtsp': {
      if (!str(a['url'], 2048) || !isEvery(a['every'])) return null;
      const url = a['url'].trim();
      return /^(rtsps?|https?):\/\/[^\s]+$/i.test(url) ? { type: 'startRtsp', url, every: a['every'] } : null;
    }
    case 'exportResults':
      return (a['format'] === 'csv' || a['format'] === 'json') && unit(a['threshold'])
        ? { type: 'exportResults', format: a['format'], threshold: a['threshold'] }
        : null;
    case 'saveImage':
      return unit(a['threshold']) ? { type: 'saveImage', threshold: a['threshold'] } : null;
    default:
      return null;
  }
}

export const MODEL_FILTERS = [{ name: 'BIOTENSOR Deployment Package', extensions: ['btpkg'] }];
export const PICTURE_FILTERS = [
  { name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'tif', 'tiff', 'webp'] },
];
export const VIDEO_FILTERS = [{ name: 'Video', extensions: ['mp4', 'avi', 'mov', 'mkv', 'm4v', 'wmv'] }];
