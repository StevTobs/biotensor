/**
 * Contract between the Runtime Player's page (renderer) and its main process.
 *
 * The page never sends a file path: files and folders are chosen in the main process's own dialogs
 * (open model, picture, folder, video; save results). The page may send a camera number or an RTSP address.
 */

export const IPC = {
  call: 'runtime:call',
  action: 'runtime:action',
  event: 'runtime:event',
} as const;

export interface RuntimeError {
  code: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: RuntimeError };

/** Host methods the page may call directly (no paths in their parameters). */
export const DIRECT_METHODS = [
  'hello',
  'license.status',
  'license.refresh',
  'license.sign_in',
  'license.activate',
  'license.deactivate',
  'model.close',
  'stream.stop',
  'camera.list',
  'session.clear',
  'gpu.status',
  'gpu.install',
  'gpu.remove',
] as const;
export type DirectMethod = (typeof DIRECT_METHODS)[number];

export type Device = 'auto' | 'cpu' | 'gpu';
export type ExportFormat = 'csv' | 'json';

/** Actions that need the main process: a dialog, or starting a camera. */
export type Action =
  | { type: 'openModel'; device: Device }
  | { type: 'inferImage' }
  | { type: 'startFolder'; every: number }
  | { type: 'startVideo'; every: number }
  | { type: 'startWebcam'; index: number; every: number }
  | { type: 'startRtsp'; url: string; every: number }
  | { type: 'exportResults'; format: ExportFormat; threshold: number }
  | { type: 'saveImage'; threshold: number }
  | { type: 'restartHost' };

export interface LicenceInfo {
  edition: 'free' | 'pro';
  configured: boolean;
  state: string;
  expires_at: string | null;
  free_requires_activation: boolean;
  entitlements: Record<string, boolean | number>;
}

export interface ModelInfo {
  model_id: string;
  name: string;
  version: string;
  task: 'classification' | 'detection' | 'instance-segmentation';
  classes: string[];
  format: string;
  precision: string;
  backend: string;
  signature: string;
  device: Device;
  default_threshold: number;
  class_colors: Record<string, string | undefined>;
  package: string;
}

export interface Hello {
  version: string;
  onnxruntime: string;
  gpu_build: boolean;
  gpu_pack_active: boolean;
  licence: LicenceInfo;
  model: ModelInfo | null;
}

export interface Rle {
  size: [number, number];
  counts: number[];
}

export interface Detection {
  class_id: number;
  class_name: string;
  score: number;
  box?: [number, number, number, number];
  mask_rle?: Rle;
  mask_area?: number;
}

export interface InferResult {
  image_name: string;
  time: string;
  image: { w: number; h: number };
  results: Detection[];
  timing_ms: { preprocess: number; inference: number; postprocess: number; total: number };
}

export interface Frame {
  w: number;
  h: number;
  jpeg: string;
}

export interface GpuStatus {
  nvidia_driver: boolean;
  installed: boolean;
  version: string | null;
  can_install: boolean;
  active: boolean;
  providers: string[];
}

export interface LicenceRow {
  license_id: string;
  edition?: string;
  term?: string;
  status?: string;
  expires_at?: string | null;
  seats?: number;
  seats_used?: number;
  organization?: string;
}

export type RuntimeEvent =
  | {
      method: 'stream.frame';
      params: { stream_id: string; frame: Frame; result: InferResult; fps: number; count: number };
    }
  | {
      method: 'stream.status';
      params: {
        stream_id: string;
        state: 'running' | 'reconnecting' | 'skipped' | 'ended' | 'stopped' | 'error';
        retry_in_s?: number;
        count?: number;
        code?: string;
        message?: string;
        name?: string;
      };
    }
  | { method: 'gpu.progress'; params: { stage: string; percent: number } }
  | { method: 'host.state'; params: { state: 'starting' | 'ready' | 'stopped' | 'failed' | 'unavailable' } };

export interface RuntimeBridge {
  call<T>(method: DirectMethod, params?: Record<string, unknown>): Promise<Result<T>>;
  action<T>(action: Action): Promise<Result<T> | { ok: false; cancelled: true }>;
  onEvent(listener: (e: RuntimeEvent) => void): () => void;
}
