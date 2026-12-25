/**
 * Validation of dataset / label / training / export requests from the renderer before they reach the engine
 * host. Only listed methods pass, only with the listed fields and types; anything else is refused (0400).
 * File paths never come from the renderer: imports and test pictures are picked in a system dialog by main.
 */
import type { WorkMethod } from '../../shared/ipc';

type Clean = Record<string, unknown>;
type Sanitizer = (raw: Record<string, unknown>) => Clean | null;

const isInt = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isId = (v: unknown): v is number => isInt(v, 1);
const ids = (v: unknown): number[] | null =>
  Array.isArray(v) && v.length > 0 && v.length <= 10_000 && v.every(isId) ? [...v] : null;
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v);
const isName = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const SHAPE_KEYS = ['id', 'class_id', 'kind', 'box', 'points', 'mask', 'origin', 'confidence', 'review'];

/** Structure only; the engine host checks ranges, classes and the image size. */
function cleanShape(v: unknown): Clean | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (!Object.keys(r).every((k) => SHAPE_KEYS.includes(k)) || !isId(r['class_id'])) return null;
  const out: Clean = { class_id: r['class_id'], kind: r['kind'] };
  for (const k of ['origin', 'review'] as const)
    if (r[k] !== undefined) {
      if (typeof r[k] !== 'string') return null;
      out[k] = r[k];
    }
  if (r['confidence'] !== undefined && r['confidence'] !== null) {
    if (!isNum(r['confidence'])) return null;
    out['confidence'] = r['confidence'];
  }
  if (r['kind'] === 'box') {
    const b = r['box'];
    if (!Array.isArray(b) || b.length !== 4 || !b.every(isNum)) return null;
    out['box'] = [...b];
  } else if (r['kind'] === 'polygon') {
    const p = r['points'];
    if (!Array.isArray(p) || p.length < 3 || p.length > 2000) return null;
    if (!p.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every(isNum))) return null;
    out['points'] = p.map((pt) => [...(pt as number[])]);
  } else if (r['kind'] === 'mask') {
    const m = r['mask'] as Record<string, unknown> | null;
    if (typeof m !== 'object' || m === null) return null;
    const size = m['size'];
    const counts = m['counts'];
    if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => isInt(n, 1, 20_000))) return null;
    if (!Array.isArray(counts) || counts.length > 400_000 || !counts.every((n) => isInt(n))) return null;
    out['mask'] = { size: [...size], counts: [...counts] };
  } else return null;
  return out;
}

const AUGMENT_KEYS = ['flip', 'vflip', 'rotate', 'scale', 'color'];

const NODE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const FLOW_KINDS = ['input', 'model', 'output'];

/** BT-04.07 workflow graph from the page: shape and sizes only (the host checks the meaning). */
export function cleanFlowGraph(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  const nodes = g['nodes'];
  const edges = g['edges'];
  if (!Array.isArray(nodes) || !Array.isArray(edges) || nodes.length > 100 || edges.length > 300) return null;
  const outNodes: Record<string, unknown>[] = [];
  for (const n of nodes as unknown[]) {
    if (typeof n !== 'object' || n === null) return null;
    const node = n as Record<string, unknown>;
    const id = node['id'];
    const kind = node['kind'];
    if (typeof id !== 'string' || !NODE_ID.test(id) || typeof kind !== 'string' || !FLOW_KINDS.includes(kind))
      return null;
    const x = node['x'];
    const y = node['y'];
    const c = (typeof node['config'] === 'object' && node['config'] !== null ? node['config'] : {}) as Record<
      string,
      unknown
    >;
    const config: Record<string, unknown> = {};
    if (c['source'] === 'project' || c['source'] === 'folder') config['source'] = c['source'];
    if (isExportName(c['export'])) config['export'] = c['export'];
    if (isNum(c['threshold']) && c['threshold'] >= 0.05 && c['threshold'] <= 0.99)
      config['threshold'] = c['threshold'];
    if (
      Array.isArray(c['classes']) &&
      c['classes'].length <= 100 &&
      c['classes'].every((v) => typeof v === 'string' && v.length <= 60)
    )
      config['classes'] = c['classes'];
    if (typeof c['crop'] === 'boolean') config['crop'] = c['crop'];
    if (typeof c['label'] === 'string' && c['label'].length <= 40) config['label'] = c['label'];
    if (c['format'] === 'csv' || c['format'] === 'json') config['format'] = c['format'];
    outNodes.push({ id, kind, x: isNum(x) ? x : 0, y: isNum(y) ? y : 0, config });
  }
  const outEdges: Record<string, string>[] = [];
  for (const e of edges as unknown[]) {
    if (typeof e !== 'object' || e === null) return null;
    const from = (e as Record<string, unknown>)['from'];
    const to = (e as Record<string, unknown>)['to'];
    if (typeof from !== 'string' || typeof to !== 'string' || !NODE_ID.test(from) || !NODE_ID.test(to))
      return null;
    outEdges.push({ from, to });
  }
  return { nodes: outNodes, edges: outEdges };
}

const flowName = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 80;

const none: Sanitizer = (raw) => (Object.keys(raw).length === 0 ? {} : null);
const only =
  (allowed: readonly string[], check: Sanitizer): Sanitizer =>
  (raw) =>
    Object.keys(raw).every((k) => allowed.includes(k)) ? check(raw) : null;

const imageFilterOk = (f: unknown): boolean =>
  f === 'all' || f === 'unlabeled' || f === 'labeled' || f === 'review' || isId(f);

const SANITIZERS: Record<WorkMethod, Sanitizer> = {
  'dataset.list': only(['offset', 'limit', 'filter'], (r) => {
    const f = r['filter'];
    return isInt(r['offset']) && isInt(r['limit'], 1, 500) && imageFilterOk(f)
      ? { offset: r['offset'], limit: r['limit'], filter: f }
      : null;
  }),
  'dataset.position': only(['image_id', 'filter'], (r) =>
    isId(r['image_id']) && imageFilterOk(r['filter'])
      ? { image_id: r['image_id'], filter: r['filter'] }
      : null,
  ),
  'dataset.stats': none,
  'dataset.remove': only(['image_ids'], (r) => {
    const list = ids(r['image_ids']);
    return list ? { image_ids: list } : null;
  }),
  'class.list': none,
  'class.create': only(['name', 'color'], (r) => {
    if (!isName(r['name'])) return null;
    if (r['color'] !== undefined && !isColor(r['color'])) return null;
    return r['color'] === undefined ? { name: r['name'] } : { name: r['name'], color: r['color'] };
  }),
  'class.update': only(['id', 'name', 'color'], (r) => {
    if (!isId(r['id'])) return null;
    const out: Clean = { id: r['id'] };
    if (r['name'] !== undefined) {
      if (!isName(r['name'])) return null;
      out['name'] = r['name'];
    }
    if (r['color'] !== undefined) {
      if (!isColor(r['color'])) return null;
      out['color'] = r['color'];
    }
    return Object.keys(out).length > 1 ? out : null;
  }),
  'class.delete': only(['id'], (r) => (isId(r['id']) ? { id: r['id'] } : null)),
  'annotation.setLabel': only(['image_ids', 'class_id'], (r) => {
    const list = ids(r['image_ids']);
    const cls = r['class_id'];
    return list && (cls === null || isId(cls)) ? { image_ids: list, class_id: cls } : null;
  }),
  'job.get': only(['id'], (r) =>
    typeof r['id'] === 'string' && UUID.test(r['id']) ? { id: r['id'] } : null,
  ),
  'job.list': only(['active'], (r) =>
    r['active'] === undefined ? {} : typeof r['active'] === 'boolean' ? { active: r['active'] } : null,
  ),
  'ai.status': none,
  // B-14: what is downloaded and from where is pinned in the installer (weights.json), never sent from here
  'ai.weights': only(['verify'], (r) =>
    r['verify'] === undefined ? {} : typeof r['verify'] === 'boolean' ? { verify: r['verify'] } : null,
  ),
  'ai.repairWeights': none,
  'ai.updateEngine': none, // B-17: the wheels come from the installer, nothing is sent from here
  'annotation.shapes': only(['image_id'], (r) => (isId(r['image_id']) ? { image_id: r['image_id'] } : null)),
  'annotation.saveShapes': only(['image_id', 'shapes'], (r) => {
    const shapes = r['shapes'];
    if (!isId(r['image_id']) || !Array.isArray(shapes) || shapes.length > 500) return null;
    const clean = shapes.map(cleanShape);
    return clean.every((c) => c !== null) ? { image_id: r['image_id'], shapes: clean } : null;
  }),
  'annotation.review': only(['annotation_ids', 'review'], (r) => {
    const list = ids(r['annotation_ids']);
    const review = r['review'];
    return list && (review === 'none' || review === 'accepted' || review === 'rejected')
      ? { annotation_ids: list, review }
      : null;
  }),
  'annotation.pending': only(['limit'], (r) =>
    r['limit'] === undefined ? {} : isInt(r['limit'], 1, 1000) ? { limit: r['limit'] } : null,
  ),
  'annotation.segmentAssist': only(['image_id', 'box', 'include', 'exclude'], (r) => {
    const box = r['box'];
    if (!isId(r['image_id']) || !Array.isArray(box) || box.length !== 4 || !box.every(isNum)) return null;
    const pts = (v: unknown): v is [number, number][] =>
      Array.isArray(v) &&
      v.length <= 50 &&
      v.every((p) => Array.isArray(p) && p.length === 2 && (p as unknown[]).every(isNum));
    const out: Record<string, unknown> = { image_id: r['image_id'], box };
    for (const k of ['include', 'exclude'] as const) {
      if (r[k] === undefined) continue;
      if (!pts(r[k])) return null;
      out[k] = r[k];
    }
    return out;
  }),
  'annotation.autoLabel': only(['name', 'source', 'threshold', 'scope', 'image_ids'], (r) => {
    const out: Record<string, unknown> = {};
    if (r['source'] === 'coco') {
      if (r['name'] !== undefined) return null;
      out['source'] = 'coco';
    } else {
      if (r['source'] !== undefined && r['source'] !== 'model') return null;
      if (!isExportName(r['name'])) return null;
      out['name'] = r['name'];
    }
    const th = r['threshold'];
    if (th !== undefined) {
      if (!isNum(th) || th < 0.05 || th > 0.99) return null;
      out['threshold'] = th;
    }
    const scope = r['scope'];
    if (scope !== undefined) {
      if (scope !== 'unlabeled' && scope !== 'selected') return null;
      out['scope'] = scope;
    }
    if (r['image_ids'] !== undefined) {
      const list = ids(r['image_ids']);
      if (!list) return null;
      out['image_ids'] = list;
    }
    if (out['scope'] === 'selected' && !out['image_ids']) return null;
    return out;
  }),
  'annotation.clearSuggestions': none,
  'annotation.cocoInfo': none,
  'annotation.quality': none,
  'dataset.quality': none,
  'dataset.qualityReport': none,
  'dataset.analysis': only(['seed'], (r) =>
    r['seed'] === undefined ? {} : isInt(r['seed'], 0, 2 ** 31 - 1) ? { seed: r['seed'] } : null,
  ),
  'dataset.versions': none,
  'dataset.freeze': only(['name', 'split_by', 'seed'], (r) => {
    if (typeof r['name'] !== 'string' || r['name'].trim().length === 0 || r['name'].length > 80) return null;
    const out: Clean = { name: r['name'] };
    if (r['split_by'] !== undefined) {
      if (r['split_by'] !== 'image' && r['split_by'] !== 'session') return null;
      out['split_by'] = r['split_by'];
    }
    if (r['seed'] !== undefined) {
      if (!isInt(r['seed'], 0, 2 ** 31 - 1)) return null;
      out['seed'] = r['seed'];
    }
    return out;
  }),
  'hardware.info': only(['refresh'], (r) =>
    r['refresh'] === undefined ? {} : typeof r['refresh'] === 'boolean' ? { refresh: r['refresh'] } : null,
  ),
  'hardware.benchmark': only(['device', 'architecture', 'image_size', 'batch_size'], (r) => {
    const out: Clean = {};
    const d = r['device'];
    if (d !== undefined) {
      if (d !== 'auto' && d !== 'cuda' && d !== 'cpu') return null;
      out['device'] = d;
    }
    const a = r['architecture'];
    if (a !== undefined) {
      if (a !== 'mobilenet_v3_large' && a !== 'resnet18') return null;
      out['architecture'] = a;
    }
    if (r['image_size'] !== undefined) {
      if (!isInt(r['image_size'], 64, 640)) return null;
      out['image_size'] = r['image_size'];
    }
    if (r['batch_size'] !== undefined) {
      if (!isInt(r['batch_size'], 1, 512)) return null;
      out['batch_size'] = r['batch_size'];
    }
    return out;
  }),
  'hardware.estimate': only(['images', 'epochs'], (r) =>
    isInt(r['images'], 0, 10_000_000) && isInt(r['epochs'], 0, 300)
      ? { images: r['images'], epochs: r['epochs'] }
      : null,
  ),
  'ai.install': only(['variant'], (r) =>
    r['variant'] === undefined
      ? {}
      : r['variant'] === 'auto' || r['variant'] === 'cuda' || r['variant'] === 'cpu'
        ? { variant: r['variant'] }
        : null,
  ),
  'job.cancel': only(['id'], (r) =>
    typeof r['id'] === 'string' && UUID.test(r['id']) ? { id: r['id'] } : null,
  ),
  'train.options': none,
  'train.start': only(
    [
      'architecture',
      'epochs',
      'batch_size',
      'learning_rate',
      'image_size',
      'device',
      'pretrained',
      'split_by',
      'version_id',
      'optimizer',
      'augment',
      'patience',
      'queue',
    ],
    (r) => {
      const out: Clean = {};
      if (r['architecture'] !== undefined) {
        if (typeof r['architecture'] !== 'string' || !/^[a-z0-9_]{1,64}$/.test(r['architecture']))
          return null;
        out['architecture'] = r['architecture'];
      }
      for (const [key, min, max] of [
        ['epochs', 1, 300],
        ['batch_size', 1, 512],
        ['image_size', 64, 1024],
        ['patience', 1, 300],
      ] as const) {
        if (r[key] !== undefined) {
          if (!isInt(r[key], min, max)) return null;
          out[key] = r[key];
        }
      }
      const lr = r['learning_rate'];
      if (lr !== undefined) {
        if (typeof lr !== 'number' || !Number.isFinite(lr) || lr < 1e-6 || lr > 1) return null;
        out['learning_rate'] = lr;
      }
      if (r['device'] !== undefined) {
        if (r['device'] !== 'auto' && r['device'] !== 'cpu' && r['device'] !== 'cuda') return null;
        out['device'] = r['device'];
      }
      if (r['split_by'] !== undefined) {
        if (r['split_by'] !== 'image' && r['split_by'] !== 'session') return null;
        out['split_by'] = r['split_by'];
      }
      if (r['version_id'] !== undefined) {
        if (!isId(r['version_id'])) return null;
        out['version_id'] = r['version_id'];
      }
      if (r['pretrained'] !== undefined) {
        if (typeof r['pretrained'] !== 'boolean') return null;
        out['pretrained'] = r['pretrained'];
      }
      if (r['optimizer'] !== undefined) {
        if (r['optimizer'] !== 'adamw' && r['optimizer'] !== 'sgd') return null;
        out['optimizer'] = r['optimizer'];
      }
      if (r['augment'] !== undefined) {
        const a = r['augment'];
        if (typeof a !== 'object' || a === null || Array.isArray(a)) return null;
        const entries = Object.entries(a as Record<string, unknown>);
        if (!entries.every(([k, v]) => AUGMENT_KEYS.includes(k) && typeof v === 'boolean')) return null;
        out['augment'] = Object.fromEntries(entries);
      }
      if (r['queue'] !== undefined) {
        if (typeof r['queue'] !== 'boolean') return null;
        out['queue'] = r['queue'];
      }
      return out;
    },
  ),
  'train.stop': none,
  'train.resume': only(['run_id'], (r) => (isId(r['run_id']) ? { run_id: r['run_id'] } : null)),
  'train.queue': none,
  'train.unqueue': only(['id'], (r) => (isId(r['id']) ? { id: r['id'] } : null)),
  'train.runs': none,
  'train.run': only(['run_id'], (r) => (isId(r['run_id']) ? { run_id: r['run_id'] } : null)),
  'export.run': only(['model_id'], (r) => (isId(r['model_id']) ? { model_id: r['model_id'] } : null)),
  'export.list': none,
  // B-03: only which export; format (ONNX FP32), edition and the unsigned package are decided by the host
  'export.package': only(['name'], (r) => (isExportName(r['name']) ? { name: r['name'] } : null)),
  'workflow.validate': only(['graph'], (r) => {
    const graph = cleanFlowGraph(r['graph']);
    return graph ? { graph } : null;
  }),
  'workflow.save': only(['name', 'graph', 'new_version'], (r) => {
    const graph = cleanFlowGraph(r['graph']);
    const nv = r['new_version'];
    if (!graph || !flowName(r['name']) || (nv !== undefined && typeof nv !== 'boolean')) return null;
    return nv === undefined ? { name: r['name'], graph } : { name: r['name'], graph, new_version: nv };
  }),
  'workflow.list': none,
  'workflow.get': only(['id'], (r) => (isId(r['id']) ? { id: r['id'] } : null)),
  'workflow.versions': only(['name'], (r) => (flowName(r['name']) ? { name: r['name'] } : null)),
  'workflow.delete': only(['name'], (r) => (flowName(r['name']) ? { name: r['name'] } : null)),
  'workflow.run': only(['graph', 'name', 'debug', 'limit'], (r) => {
    const graph = cleanFlowGraph(r['graph']);
    if (!graph) return null;
    const out: Record<string, unknown> = { graph };
    if (r['name'] !== undefined) {
      if (!flowName(r['name'])) return null;
      out['name'] = r['name'];
    }
    if (r['debug'] !== undefined) {
      if (typeof r['debug'] !== 'boolean') return null;
      out['debug'] = r['debug'];
    }
    if (r['limit'] !== undefined) {
      if (!isInt(r['limit'], 1, 5000)) return null;
      out['limit'] = r['limit'];
    }
    return out;
  }),
  'workflow.preview': only(['graph', 'image_id'], (r) => {
    const graph = cleanFlowGraph(r['graph']);
    return graph && isId(r['image_id']) ? { graph, image_id: r['image_id'] } : null;
  }),
  'export.speed': only(['name', 'device'], (r) => {
    const device = r['device'];
    if (!isExportName(r['name'])) return null;
    if (device === undefined) return { name: r['name'] };
    return device === 'auto' || device === 'cpu' || device === 'cuda' ? { name: r['name'], device } : null;
  }),
  'history.state': none,
  'history.undo': none,
  'history.redo': none,
};

/** Waiting for PyTorch to load the first time can take a while; everything else answers quickly. */
export const WORK_TIMEOUT_MS: Record<WorkMethod, number> = Object.fromEntries(
  Object.keys(SANITIZERS).map((m) => [
    m,
    m === 'train.options' || m === 'train.start' || m === 'train.resume' ? 180_000 : 30_000,
  ]),
) as Record<WorkMethod, number>;

export function isWorkMethod(method: unknown): method is WorkMethod {
  return typeof method === 'string' && Object.prototype.hasOwnProperty.call(SANITIZERS, method);
}

export function sanitizeWorkParams(method: WorkMethod, raw: unknown): Clean | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return SANITIZERS[method](raw as Record<string, unknown>);
}

/** Export names as the engine makes them (letters, digits, . _ -; no folders). */
export function isExportName(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v);
}

/** `bt-image://thumb/12?p=...` -> { kind, id }; anything else -> null. */
export function parseImageUrl(url: string): { kind: 'thumb' | 'full'; id: number } | null {
  const m = /^bt-image:\/\/(thumb|full)\/(\d{1,12})(?:\?.*)?$/.exec(url);
  if (!m) return null;
  const id = Number(m[2]);
  return id >= 1 ? { kind: m[1] as 'thumb' | 'full', id } : null;
}

/** `bt-image://preview/<job uuid>/<n>` -> tested frame n of a video test (BT-04.06.11); anything else -> null. */
export function parsePreviewUrl(url: string): { jobId: string; index: number } | null {
  const m =
    /^bt-image:\/\/preview\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\d{1,3})(?:\?.*)?$/.exec(
      url,
    );
  if (!m) return null;
  const index = Number(m[2]);
  return index < 300 ? { jobId: m[1] as string, index } : null;
}

const IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
};

/** Content type of a picture served on bt-image:// (the host only returns these kinds of files). */
export function imageMimeFor(file: string): string | null {
  const dot = file.lastIndexOf('.');
  return dot < 0 ? null : (IMAGE_MIME[file.slice(dot).toLowerCase()] ?? null);
}

export const IMAGE_FILE_FILTERS = [
  { name: 'รูปภาพ', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'tif', 'tiff'] },
];

/** Videos Chromium can play in the model test; other formats still get results, without playback. */
export function videoMimeFor(file: string): string | null {
  const ext = file.toLowerCase().split('.').pop() ?? '';
  return (
    (
      {
        mp4: 'video/mp4',
        m4v: 'video/mp4',
        mov: 'video/mp4',
        webm: 'video/webm',
        mkv: 'video/webm',
      } as Record<string, string>
    )[ext] ?? null
  );
}

/** One `bytes=a-b` / `bytes=a-` / `bytes=-n` range; null = no Range header (whole file); 'invalid' = 416. */
export function parseRange(header: string | null, size: number): [number, number] | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '') || size <= 0) return 'invalid';
  let start: number;
  let end: number;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start <= end && start < size ? [start, end] : 'invalid';
}
