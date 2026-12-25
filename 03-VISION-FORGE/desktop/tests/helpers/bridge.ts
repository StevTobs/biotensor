import { cleanup } from '@testing-library/react';
import { vi } from 'vitest';
import type {
  UpdateBridge,
  UpdateStatus,
  FlowGraph,
  AppInfo,
  BenchmarkResult,
  DatasetAnalysis,
  DatasetVersion,
  WeightsStatus,
  QualityReport,
  RunDetail,
  ExportInfo,
  Shape,
  HardwareInfo,
  CreateProjectRequest,
  ForgeBridge,
  ForgeResult,
  LicenseBridge,
  LicenseStatus,
  LicenseSummary,
  OpenProjectInfo,
  ProjectBridge,
  ProjectSummary,
  ProjectSettings,
  ProjectUpdate,
  RecentProject,
  ImageItem,
  JobInfo,
  ProjectClass,
  TrainOptions,
  TrainingRun,
  WorkBridge,
  WorkMethod,
  WorkMethods,
  AiStatus,
  AppSettingsPatch,
  SettingsView,
} from '../../shared/ipc';

export const appInfo: AppInfo = {
  name: 'BIOTENSOR Vision Forge',
  version: '0.1.0',
  electron: '45',
  chrome: '140',
  platform: 'win32',
  arch: 'x64',
  development: false,
};

/** Sample statuses (test data only). */
export function status(overrides: Partial<LicenseStatus> = {}): LicenseStatus {
  return {
    configured: true,
    state: 'not_activated',
    usable: false,
    read_only: false,
    edition: null,
    features: {},
    limits: {},
    refresh_after: null,
    expires_at: null,
    license_expires_at: null,
    reason: null,
    signed_in: false,
    ...overrides,
  };
}

export const ACTIVE_LITE = status({
  state: 'active',
  usable: true,
  edition: 'lite',
  features: { 'forge.workflow.enabled': true, 'forge.export.tensorrt': false },
  limits: { 'forge.workflow.max_ai_nodes': 2 },
  refresh_after: '2027-01-12T00:00:00+00:00',
  expires_at: '2027-01-26T00:00:00+00:00',
  license_expires_at: '2027-03-13T00:00:00+00:00',
});

export const SAMPLE_LICENSE: LicenseSummary = {
  license_id: '11111111-2222-4333-8444-555555555555',
  product: 'vision-forge',
  edition: 'professional',
  term: 'annual',
  status: 'active',
  seats: 2,
  seats_used: 0,
  starts_at: '2026-12-01T00:00:00+00:00',
  expires_at: '2027-12-01T00:00:00+00:00',
  organization: 'ตัวอย่าง บริษัท เอ (Sample)',
};

export const ok = <T>(value: T): ForgeResult<T> => ({ ok: true, value });
export const fail = <T>(code: string, extra: { used?: number; allowed?: number } = {}): ForgeResult<T> => ({
  ok: false,
  error: { code, message: code, ...extra },
});

export function licenseBridge(initial: LicenseStatus = status()) {
  return {
    status: vi.fn(async () => ok(initial)),
    refresh: vi.fn(async () => ok(initial)),
    signIn: vi.fn(async () => ok({ licenses: [SAMPLE_LICENSE] })),
    licenses: vi.fn(async () => ok({ licenses: [SAMPLE_LICENSE] })),
    signOut: vi.fn(async () => ok({ signed_in: false as const })),
    activate: vi.fn(async () => ok(ACTIVE_LITE)),
    startTrial: vi.fn(async () => ok(ACTIVE_LITE)),
    deactivate: vi.fn(async () => ok(status())),
    checkWorkflow: vi.fn(async () => ok({ ok: true as const, used: 2, allowed: 2 })),
  } satisfies LicenseBridge;
}

export const SAMPLE_LOCATION = 'C:\\Users\\sample\\Documents\\BIOTENSOR Projects';

export const SAMPLE_PROJECT_PATH = `${SAMPLE_LOCATION}\\Shrimp HP (ตัวอย่าง)`;

export function openProject(overrides: Partial<OpenProjectInfo> = {}): OpenProjectInfo {
  return {
    id: '7a3c2f4e-0000-4000-8000-000000000001',
    name: 'Shrimp HP (ตัวอย่าง)',
    task: 'detection',
    path: SAMPLE_PROJECT_PATH,
    created_at: '2026-12-13T08:00:00Z',
    updated_at: '2026-12-13T08:00:00Z',
    schema_version: 1,
    created_with_app_version: '0.1.0',
    read_only: false,
    read_only_reason: null,
    task_included: true,
    ...overrides,
  };
}

export function projectSettings(overrides: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    ...openProject(),
    images: 0,
    annotations: 0,
    classes: 0,
    training_runs: 0,
    models: 0,
    size_bytes: 151552,
    size_files: 3,
    size_complete: true,
    task_locked: false,
    last_backup_at: null,
    ...overrides,
  };
}

export function projectBridge() {
  const saved: ProjectUpdate = {};
  return {
    defaultLocation: vi.fn(async () => ok(SAMPLE_LOCATION)),
    chooseLocation: vi.fn(async (): Promise<string | null> => 'D:\\Sample Data'),
    create: vi.fn(async (req: CreateProjectRequest) =>
      ok<ProjectSummary>({
        id: '7a3c2f4e-0000-4000-8000-000000000001',
        name: req.name.trim(),
        task: req.task,
        path: `${req.location}\\${req.name.trim()}`,
        created_at: '2026-12-13T08:00:00Z',
        schema_version: 1,
      }),
    ),
    chooseProject: vi.fn(async (): Promise<string | null> => SAMPLE_PROJECT_PATH),
    open: vi.fn(async (folder: string) => ok<OpenProjectInfo>(openProject({ path: folder }))),
    close: vi.fn(async () => ok({ open: false as const })),
    current: vi.fn(async () => ok<OpenProjectInfo | null>(null)),
    recent: vi.fn(async () => ok<{ projects: RecentProject[] }>({ projects: [] })),
    forgetRecent: vi.fn(async () => ok({ removed: true })),
    // Like the engine: a saved change shows in later reads
    settings: vi.fn(async () => ok<ProjectSettings>(projectSettings({ ...saved }))),
    update: vi.fn(async (changes: ProjectUpdate) => {
      Object.assign(saved, changes);
      return ok<OpenProjectInfo>(openProject({ ...saved }));
    }),
    rollbackUpgrade: vi.fn(async () =>
      ok<OpenProjectInfo>(
        openProject({
          rollback: null,
          rolled_back: {
            from_version: 2,
            to_version: 1,
            kept: 'project.db.before-rollback-sample.bak',
          },
        }),
      ),
    ),
    importProject: vi.fn(async (): Promise<ForgeResult<{ job_id: string; name: string }> | null> =>
      ok({ job_id: '7a3c2f4e-0000-4000-8000-0000000000c1', name: 'Sample' }),
    ),
    importedPath: vi.fn(async (): Promise<ForgeResult<string>> => ok(SAMPLE_PROJECT_PATH)),
    backup: vi.fn(async (): Promise<ForgeResult<{ job_id: string; file: string }> | null> =>
      ok({ job_id: '7a3c2f4e-0000-4000-8000-0000000000b1', file: 'Sample-backup-20261214-120000.zip' }),
    ),
  } satisfies ProjectBridge;
}

const GIB = 1024 ** 3;
export const SAMPLE_BENCHMARK: BenchmarkResult = {
  device: 'cuda',
  gpu: 'Sample GPU',
  architecture: 'resnet18',
  image_size: 320,
  batch_requested: 32,
  batch_ok: 16,
  train_images_per_second: 200,
  inference_fps: 120,
  inference_fps_by_size: { '224': 150, '320': 120, '640': 60 },
  peak_vram_bytes: 2 * GIB,
  synthetic: true,
};

/** Sample hardware (ตัวอย่าง): a laptop with an 8 GB NVIDIA GPU. */
export function sampleHardware(overrides: Partial<HardwareInfo> = {}): HardwareInfo {
  return {
    cpu: { name: 'Sample CPU 10-core', logical_cores: 10 },
    ram: { total_bytes: 16 * GIB, available_bytes: 8 * GIB },
    disk: { path: 'C:\\Projects', total_bytes: 500 * GIB, free_bytes: 100 * GIB },
    gpus: [
      {
        vendor: 'NVIDIA',
        name: 'Sample GPU',
        vram_bytes: 8 * GIB,
        vram_free_bytes: 7 * GIB,
        driver: '591.44',
        compute_capability: 12,
        driver_cuda: '13.1',
      },
    ],
    video: [{ name: 'Sample GPU', driver: '32.0' }],
    accelerators: [],
    os: 'Windows 11',
    engine: { available: true, device: 'cuda', torch: '2.14.0+cu130', cuda: '13.0' },
    cuda: { state: 'ok', torch_cuda: '13.0', driver_cuda: '13.1' },
    recommended: {
      device: 'cuda',
      cpu_fallback: false,
      fallback_reason: null,
      batch_size: 32,
      image_size: 320,
      architecture: 'resnet18',
      warnings: [],
    },
    benchmark: null,
    ...overrides,
  };
}

/** In-memory stand-in for the engine host's dataset / training methods (sample data only). */
export interface FakeWork {
  classes: ProjectClass[];
  images: ImageItem[];
  runs: TrainingRun[];
  options: TrainOptions;
  jobs: Map<string, JobInfo>;
  calls: { method: WorkMethod; params: unknown }[];
  undoLabel?: string;
  ai?: AiStatus;
  hardware?: HardwareInfo;
  quality?: QualityReport;
  versions?: DatasetVersion[];
  /** B-14 pretrained weights status (sample data). */
  weights?: WeightsStatus;
  /** B-04 analysis to return instead of the one counted from the images' class labels. */
  analysis?: DatasetAnalysis;
  /** BT-04.04 shapes per image id (sample data). */
  shapes?: Map<number, Shape[]>;
  /** BT-04.05 / 04.06 sample run detail and queue */
  runDetail?: RunDetail;
  exports?: ExportInfo[];
  /** What the fake Auto Label job returns (default: 2 pictures, 3 suggestions). */
  autoLabelResult?: {
    images: number;
    labelled: number;
    suggestions: number;
    unreadable: number;
    unknown_classes: string[];
  };
  /** annotation.cocoInfo answer (default: "car" matches, not downloaded yet). */
  coco?: {
    available: boolean;
    task_ok: boolean;
    matches: { class: string; coco: string[] }[];
    downloaded: boolean;
    bytes: number;
  };
  pending?: {
    id: number;
    image_id: number;
    class_id: number;
    kind: string;
    confidence: number | null;
    origin: string;
  }[];
  queue?: { id: number; position: number; queued_at: string; architecture?: string; epochs?: number }[];
  /** BT-04.07 saved workflows (sample data) and the AI-node limit the fake host answers with. */
  workflows?: { id: number; name: string; version: number; graph: FlowGraph; updated_at: string }[];
  flowAllowed?: number;
  fail: Partial<Record<WorkMethod, { code: string; message: string; reason?: string; classes?: string[] }>>;
}

export function fakeWork(overrides: Partial<FakeWork> = {}): FakeWork {
  return {
    classes: [],
    images: [],
    runs: [],
    options: { available: false, reason: 'not_installed' },
    jobs: new Map(),
    calls: [],
    fail: {},
    ...overrides,
  };
}

export function workBridge(state: FakeWork = fakeWork()): WorkBridge & { state: FakeWork } {
  let nextClass = 100;
  const handle = (method: WorkMethod, params: Record<string, unknown>): unknown => {
    switch (method) {
      case 'class.list':
        return { classes: state.classes };
      case 'class.create': {
        const c = { id: (nextClass += 1), name: String(params['name']), color: '#39E6B0' };
        state.classes.push(c);
        return c;
      }
      case 'class.delete':
        state.classes = state.classes.filter((c) => c.id !== params['id']);
        return { deleted: true, labels_removed: 0 };
      case 'class.update':
        return state.classes.find((c) => c.id === params['id']);
      case 'dataset.list': {
        const f = params['filter'];
        const items = state.images.filter((i) =>
          f === 'unlabeled'
            ? i.class_id === null
            : f === 'labeled'
              ? i.class_id !== null
              : typeof f === 'number'
                ? i.class_id === f
                : true,
        );
        // like the host: one page of the list (LIMIT / OFFSET)
        const offset = typeof params['offset'] === 'number' ? params['offset'] : 0;
        const limit = typeof params['limit'] === 'number' ? params['limit'] : 200;
        return { total: items.length, items: items.slice(offset, offset + limit) };
      }
      case 'dataset.position': {
        // like the host: the index in the 'all' list ordered by id; null when the picture is gone
        const id = params['image_id'];
        const sorted = [...state.images].sort((a, b) => a.id - b.id);
        const at = sorted.findIndex((i) => i.id === id);
        return { index: at < 0 ? null : at };
      }
      case 'dataset.stats': {
        const labeled = state.images.filter((i) => i.class_id !== null);
        const per = new Map<number, number>();
        for (const i of labeled) per.set(i.class_id as number, (per.get(i.class_id as number) ?? 0) + 1);
        return {
          images: state.images.length,
          labeled: labeled.length,
          unlabeled: state.images.length - labeled.length,
          per_class: [...per].map(([class_id, count]) => ({ class_id, count })),
        };
      }
      case 'annotation.setLabel': {
        const ids = params['image_ids'] as number[];
        for (const i of state.images)
          if (ids.includes(i.id)) i.class_id = params['class_id'] as number | null;
        return { updated: ids.length };
      }
      case 'dataset.remove': {
        const ids = params['image_ids'] as number[];
        state.images = state.images.filter((i) => !ids.includes(i.id));
        return { removed: ids.length };
      }
      case 'job.get': {
        const job = state.jobs.get(String(params['id']));
        return job;
      }
      case 'job.cancel':
        return { cancelled: true };
      case 'annotation.shapes': {
        const img = state.images.find((i) => i.id === params['image_id']);
        return {
          image: { id: img?.id ?? 0, width: img?.width ?? 0, height: img?.height ?? 0 },
          shapes: state.shapes?.get(params['image_id'] as number) ?? [],
        };
      }
      case 'annotation.saveShapes': {
        state.shapes ??= new Map();
        let next = 1000;
        const saved = (params['shapes'] as Shape[]).map((x) => ({ ...x, id: (next += 1) }));
        state.shapes.set(params['image_id'] as number, saved);
        const img = state.images.find((i) => i.id === params['image_id']);
        if (img) img.shapes = saved.length;
        return { saved: saved.length, shapes: saved };
      }
      case 'annotation.review': {
        const idList = params['annotation_ids'] as number[];
        for (const list of state.shapes?.values() ?? [])
          for (const x of list)
            if (x.id !== undefined && idList.includes(x.id))
              x.review = params['review'] as NonNullable<Shape['review']>;
        return { updated: idList.length };
      }
      case 'annotation.pending':
        return { total: state.pending?.length ?? 0, items: state.pending ?? [] };
      case 'annotation.autoLabel': {
        const id = 'autolabel-job';
        state.jobs.set(id, {
          id,
          kind: 'autolabel',
          status: 'completed',
          progress: 1,
          detail: {},
          result: state.autoLabelResult ?? {
            images: 2,
            labelled: 2,
            suggestions: 3,
            unreadable: 0,
            unknown_classes: [],
          },
          error: null,
        });
        return { job_id: id, images: 2 };
      }
      case 'annotation.segmentAssist': {
        // sample cut: the box itself, shrunk by a quarter on each side (a stand-in for GrabCut)
        const img = state.images.find((i) => i.id === params['image_id']);
        const w = img?.width ?? 4;
        const h = img?.height ?? 4;
        const [bx, by, bw, bh] = (params['box'] as number[]).map((v) => Math.round(v));
        const x0 = (bx ?? 0) + Math.floor((bw ?? 0) / 4);
        const y0 = (by ?? 0) + Math.floor((bh ?? 0) / 4);
        const cw = Math.max(1, Math.floor((bw ?? 0) / 2));
        const ch =
          Math.max(1, Math.floor((bh ?? 0) / 2)) -
          ((params['exclude'] as unknown[] | undefined)?.length ?? 0);
        const counts: number[] = [];
        let run = 0;
        let value = 0;
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const bit = x >= x0 && x < x0 + cw && y >= y0 && y < y0 + ch ? 1 : 0;
            if (bit !== value) {
              counts.push(run);
              run = 0;
              value = bit;
            }
            run++;
          }
        counts.push(run);
        return { mask: { size: [h, w], counts }, area: cw * Math.max(0, ch), box: [x0, y0, cw, ch] };
      }
      case 'annotation.clearSuggestions':
        return { removed: 3 };
      case 'annotation.cocoInfo':
        return (
          state.coco ?? {
            available: true,
            task_ok: true,
            matches: [{ class: 'car', coco: ['car'] }],
            downloaded: false,
            bytes: 77844807,
          }
        );
      case 'annotation.quality':
        return { counts: { tiny: 1, no_shapes: 2 }, issues: [] };
      case 'dataset.quality':
        state.quality = {
          assessed_at: '2026-12-15T01:00:00Z',
          images: 4,
          issues: { blurry: 1, dark: 1 },
          flagged: [
            { id: 1, issues: ['blurry'], score: 0.2 },
            { id: 2, issues: ['dark'], score: 0.4 },
          ],
          near_duplicate_groups: 1,
          near_duplicate_images: 2,
        };
        state.jobs.set('7a3c2f4e-0000-4000-8000-0000000000e1', {
          id: '7a3c2f4e-0000-4000-8000-0000000000e1',
          kind: 'quality',
          status: 'completed',
          progress: 1,
          detail: {},
          result: state.quality,
          error: null,
        });
        return { job_id: '7a3c2f4e-0000-4000-8000-0000000000e1' };
      case 'dataset.qualityReport':
        return state.quality ?? { assessed_at: null };
      case 'dataset.analysis': {
        if (state.analysis) return state.analysis;
        const per = state.classes.map((c) => ({
          class_id: c.id,
          name: c.name,
          count: state.images.filter((i) => i.class_id === c.id).length,
        }));
        const present = per.map((p) => p.count).filter((n) => n > 0);
        const ratio = present.length ? Math.max(...present) / Math.min(...present) : null;
        return {
          per_class: per,
          labeled: present.reduce((a, b) => a + b, 0),
          imbalance_ratio: ratio,
          warnings: ratio !== null && ratio >= 3 ? [{ code: 'imbalanced', ratio }] : [],
          groups: 1,
          leakage: { by_image: 1, by_session: 0 },
          quality_checked: Boolean(state.quality),
        };
      }
      case 'dataset.versions':
        return { versions: state.versions ?? [] };
      case 'dataset.freeze': {
        const list = state.versions ?? [];
        const v: DatasetVersion = {
          id: list.length + 1,
          name: String(params['name']),
          split_by: params['split_by'] === 'session' ? 'session' : 'image',
          seed: 42,
          created_at: '2026-12-15T01:00:00Z',
          sha256: 'a'.repeat(64),
          images: 10,
          runs: 0,
          split: { train: 7, val: 2, test: 1 },
        };
        state.versions = [v, ...list];
        return { id: v.id, split: { train: 7, val: 2, test: 1 } };
      }
      case 'hardware.info':
        return state.hardware ?? sampleHardware();
      case 'hardware.benchmark': {
        const id = '7a3c2f4e-0000-4000-8000-0000000000d1';
        state.jobs.set(id, {
          id,
          kind: 'benchmark',
          status: 'completed',
          progress: 1,
          detail: {},
          result: SAMPLE_BENCHMARK,
          error: null,
        });
        state.hardware = { ...(state.hardware ?? sampleHardware()), benchmark: SAMPLE_BENCHMARK };
        return { job_id: id };
      }
      case 'hardware.estimate': {
        const images = Number(params['images']);
        const epochs = Number(params['epochs']);
        return {
          estimate: state.hardware?.benchmark
            ? {
                train_seconds: Math.round((images * epochs * 1.25) / 200),
                images,
                epochs,
                inference_fps: 120,
                approximate: true,
              }
            : null,
        };
      }
      case 'ai.status':
        return state.ai ?? { can_install: false, installed: false, installing: false, gpu: false };
      case 'ai.install':
        return { job_id: 'ai-job', variant: state.ai?.gpu ? 'cuda' : 'cpu' };
      case 'ai.weights':
        return state.weights ?? { can_repair: true, repairing: false, files: [] };
      case 'ai.repairWeights':
        return { job_id: 'weights-job', bytes: 22_132_113, offline: false };
      case 'ai.updateEngine':
        return { job_id: 'engine-job' };
      case 'job.list':
        return {
          jobs: [...state.jobs.values()]
            .filter((j) => params['active'] !== true || j.status === 'running')
            .map((j) => {
              const rest: Partial<JobInfo> = { ...j };
              delete rest.result;
              return rest;
            }),
        };
      case 'train.options':
        return state.options;
      case 'train.runs':
        return { runs: state.runs, running_job: null };
      case 'train.start':
        return { job_id: 'train-job', run_id: 1, split: { train: 7, val: 2, test: 2 } };
      case 'train.stop':
        return { stopping: true };
      case 'train.run':
        return (
          state.runDetail ?? {
            run_id: params['run_id'],
            epochs: [],
            evaluation: null,
            classes: null,
            split: {},
          }
        );
      case 'train.resume':
        return { job_id: 'train-job', run_id: params['run_id'], split: { train: 7, val: 2, test: 2 } };
      case 'train.queue':
        return { queue: state.queue ?? [] };
      case 'train.unqueue':
        state.queue = (state.queue ?? []).filter((q) => q.id !== params['id']);
        return { removed: 1 };
      case 'export.run':
        return { job_id: 'export-job', name: 'sample-model1' };
      case 'export.list':
        return { exports: state.exports ?? [] };
      case 'export.package':
        return { job_id: 'package-job', package: `${String(params['name'])}-onnx-fp32.btpkg` };
      case 'export.speed': {
        state.jobs.set('speed-job', {
          id: 'speed-job',
          kind: 'speed',
          status: 'completed',
          progress: 1,
          detail: {},
          result: {
            device: 'cpu',
            device_name: 'CPU',
            input: [224, 224],
            runs: 40,
            mean_ms: 12.5,
            p50_ms: 12,
            p95_ms: 15,
            fps: 80,
          },
          error: null,
        });
        return { job_id: 'speed-job' };
      }
      case 'workflow.validate': {
        const graph = params['graph'] as FlowGraph;
        const used = graph.nodes.filter((n) => n.kind === 'model').length;
        const allowed = state.flowAllowed ?? -1;
        const ok = allowed < 0 || used <= allowed;
        const problems = graph.nodes.some((n) => n.kind === 'model' && !n.config.export)
          ? [
              {
                code: 'model_missing',
                node: graph.nodes.find((n) => n.kind === 'model' && !n.config.export)?.id,
              },
            ]
          : [];
        return {
          problems,
          ai_nodes: ok ? { used, allowed, ok } : { used, allowed, ok, code: 'BT-ENG-1003' },
          valid: ok && problems.length === 0,
        };
      }
      case 'workflow.save': {
        const list = (state.workflows ??= []);
        const name = String(params['name']);
        const same = list.filter((w) => w.name === name);
        const latest = same.at(-1);
        const graph = params['graph'] as FlowGraph;
        if (latest && params['new_version'] !== true) {
          latest.graph = graph;
          return { id: latest.id, name, version: latest.version, updated_at: latest.updated_at };
        }
        const rec = {
          id: list.length + 1,
          name,
          version: (latest?.version ?? 0) + 1,
          graph,
          updated_at: '2026-12-15T00:00:00Z',
        };
        list.push(rec);
        return { id: rec.id, name, version: rec.version, updated_at: rec.updated_at };
      }
      case 'workflow.list': {
        const list = state.workflows ?? [];
        const names = [...new Set(list.map((w) => w.name))];
        return {
          workflows: names.map((n) => {
            const all = list.filter((w) => w.name === n);
            const w = all[all.length - 1] as (typeof list)[number];
            return {
              id: w.id,
              name: n,
              version: w.version,
              versions: all.length,
              updated_at: w.updated_at,
              nodes: w.graph.nodes.length,
              ai_nodes: w.graph.nodes.filter((x) => x.kind === 'model').length,
            };
          }),
        };
      }
      case 'workflow.get':
        return (state.workflows ?? []).find((w) => w.id === params['id']);
      case 'workflow.versions':
        return {
          versions: (state.workflows ?? [])
            .filter((w) => w.name === params['name'])
            .map((w) => ({ id: w.id, version: w.version, updated_at: w.updated_at })),
        };
      case 'workflow.delete': {
        const before = (state.workflows ?? []).length;
        state.workflows = (state.workflows ?? []).filter((w) => w.name !== params['name']);
        return { removed: before - state.workflows.length };
      }
      case 'workflow.run':
        state.jobs.set('wf-job', {
          id: 'wf-job',
          kind: 'workflow',
          status: 'completed',
          progress: 1,
          detail: {},
          result: {
            images: 2,
            folder: 'workflows/runs/20261215-000000',
            files: ['output-1.csv'],
            outputs: { 'output-1': 2 },
            counts: { ตัวอย่าง: 2 },
            measures: {
              'output-1': {
                images: 2,
                images_with_results: 2,
                classes: [
                  {
                    class: 'ตัวอย่าง',
                    count: 3,
                    images: 2,
                    area_min: 100,
                    area_mean: 150,
                    area_max: 200,
                    mean_score: 0.85,
                  },
                ],
                rows: [
                  {
                    image: 'a.png',
                    objects: 2,
                    counts: { ตัวอย่าง: 2 },
                    area_px: 300,
                    area_percent: 3,
                    mean_score: 0.8,
                  },
                  {
                    image: 'b.png',
                    objects: 1,
                    counts: { ตัวอย่าง: 1 },
                    area_px: 150,
                    area_percent: 1.5,
                    mean_score: 0.9,
                  },
                ],
              },
            },
            trace: [{ node: 'model-1', kind: 'model', in: 2, out: 2, ms: 12, errors: 0 }],
          },
          error: null,
        });
        return { job_id: 'wf-job', images: 2 };
      case 'workflow.preview':
        state.jobs.set('wfp-job', {
          id: 'wfp-job',
          kind: 'workflow_preview',
          status: 'completed',
          progress: 1,
          detail: {},
          result: {
            image: 'sample.png',
            image_id: params['image_id'],
            outputs: {
              'output-1': [
                { image: 'sample.png', results: [{ node: 'model-1', class: 'ตัวอย่าง', score: 0.9 }] },
              ],
            },
            trace: [{ node: 'model-1', kind: 'model', in: 1, out: 1, ms: 5 }],
            debug: false,
          },
          error: null,
        });
        return { job_id: 'wfp-job' };
      case 'history.state':
        return { undo: state.undoLabel ?? null, redo: null };
      case 'history.undo':
        return { done: state.undoLabel ?? '', undo: null, redo: state.undoLabel ?? null };
      case 'history.redo':
        return { done: '', undo: null, redo: null };
    }
    return undefined;
  };
  return {
    state,
    call: vi.fn(
      async <M extends WorkMethod>(
        method: M,
        params: WorkMethods[M]['params'],
      ): Promise<ForgeResult<WorkMethods[M]['result']>> => {
        state.calls.push({ method, params });
        const failure = state.fail[method];
        if (failure) return { ok: false, error: failure };
        if (method === 'job.get' && !state.jobs.has(String((params as { id: unknown }).id)))
          return { ok: false, error: { code: 'BT-ENG-2206', message: 'no such job' } };
        return ok(handle(method, params as Record<string, unknown>) as WorkMethods[M]['result']);
      },
    ),
    importImages: vi.fn(async () => ok({ job_id: 'import-job' })),
    predict: vi.fn(async () =>
      ok({ job_id: 'predict-job', preview: { url: 'data:image/png;base64,AA==', width: 200, height: 100 } }),
    ),
    reveal: vi.fn(async () => true),
    importVideo: vi.fn(async () => ok({ job_id: 'video-job' })),
    importAnnotations: vi.fn(async () => ok({ job_id: 'annotations-job' })),
    predictVideo: vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        value: { job_id: 'video-job', preview: 'bt-video://clip/00000000-0000-0000-0000-000000000000' },
      }),
    ),
    predictFrame: vi.fn(() => Promise.resolve({ ok: true as const, value: { job_id: 'frame-job' } })),
    runWorkflowOnFolder: vi.fn(() =>
      Promise.resolve({ ok: true as const, value: { job_id: 'wf-job', images: 2 } }),
    ),
    reportPdf: vi.fn(() => Promise.resolve({ ok: true as const, value: { file: 'evaluation-run-1.pdf' } })),
    installAiOffline: vi.fn(() =>
      Promise.resolve({ ok: true as const, value: { job_id: 'ai-job', variant: 'cpu' as const } }),
    ),
    exportDataset: vi.fn(async () => ok({ job_id: 'dataset-export-job', folder: 'D:\\Out\\Sample-dataset' })),
  };
}

export const DEFAULT_PROJECTS = 'C:\\Users\\sample\\Documents\\BIOTENSOR Projects';
/** Settings seen by the fake app bridge (reset by resetSettings). */
export const settingsState: { view: SettingsView } = {
  view: {
    settings: { theme: 'dark', language: 'th', desktopNotifications: true, projectsFolder: null },
    projectsFolder: DEFAULT_PROJECTS,
  },
};
export function resetSettings(): void {
  settingsState.view = {
    settings: { theme: 'dark', language: 'th', desktopNotifications: true, projectsFolder: null },
    projectsFolder: DEFAULT_PROJECTS,
  };
}

export const UPDATE_IDLE: UpdateStatus = {
  configured: true,
  current: '0.1.0',
  phase: 'idle',
  latest: null,
  rollback: null,
  progress: null,
  target: null,
  error: null,
  lastChecked: null,
  lastInstall: null,
};

/** A fake updater: `status` is what every call returns unless a test replaces the functions. */
export function updateBridge(status: UpdateStatus = UPDATE_IDLE): UpdateBridge {
  return {
    status: vi.fn(async () => status),
    check: vi.fn(async () => status),
    download: vi.fn(async () => status),
    install: vi.fn(async () => status),
    cancel: vi.fn(async () => status),
  };
}

export function installBridge(
  license: LicenseBridge = licenseBridge(),
  getInfo: () => Promise<AppInfo> = async () => appInfo,
  project: ProjectBridge = projectBridge(),
  work: WorkBridge = workBridge(),
  update: UpdateBridge = updateBridge(),
): ForgeBridge {
  const bridge: ForgeBridge = {
    app: {
      getInfo: vi.fn(getInfo),
      getSettings: vi.fn(async () => settingsState.view),
      setSettings: vi.fn(async (patch: AppSettingsPatch) => {
        const { resetProjectsFolder, ...rest } = patch;
        settingsState.view = {
          settings: {
            ...settingsState.view.settings,
            ...rest,
            ...(resetProjectsFolder ? { projectsFolder: null } : {}),
          },
          projectsFolder: resetProjectsFolder ? DEFAULT_PROJECTS : settingsState.view.projectsFolder,
        };
        return settingsState.view;
      }),
      recentLogs: vi.fn(async () => ['{"level":"info","event":"app_started"}']),
      openLogsFolder: vi.fn(async () => true),
      exportLogs: vi.fn(async () => true),
      saveHardwareReport: vi.fn(async () => true),
      onCloseRequest: vi.fn(() => () => undefined),
      answerClose: vi.fn(),
      chooseProjectsFolder: vi.fn(async () => {
        settingsState.view = {
          settings: { ...settingsState.view.settings, projectsFolder: 'D:\\Work\\Projects' },
          projectsFolder: 'D:\\Work\\Projects',
        };
        return settingsState.view;
      }),
    },
    shell: { openExternal: vi.fn(async () => true), rendererReady: vi.fn() },
    license,
    project,
    work,
    update,
  };
  Object.defineProperty(window, 'forge', { value: bridge, configurable: true });
  return bridge;
}

export function removeBridge(): void {
  // Unmount before the bridge goes: test files call this in afterEach, which runs before the setup file's
  // cleanup(). An unmount that still saves through the bridge (auto save) threw without it and stopped the
  // cleanup half-way, leaving earlier renders in the page ("Found multiple elements" in later tests).
  cleanup();
  Object.defineProperty(window, 'forge', { value: undefined, configurable: true });
}
