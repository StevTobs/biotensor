/**
 * Annotation Studio for Detection and Segmentation (BT-04.04): boxes, polygons and brush / eraser masks on
 * one picture at a time, with zoom / pan, copy / paste between pictures, undo / redo, auto save, review of
 * model or imported shapes, and a quality check. Coordinates are image pixels; the engine host validates
 * and stores every save (masks as PNG files in the Project).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  imageUrl,
  type ProjectClass,
  type ForgeError,
  type ForgeResult,
  type ImageFilter,
  type OpenProjectInfo,
  type Shape,
  type WorkMethods,
} from '../../../shared/ipc';
import { t, useT } from '../i18n';
import { readOnlyMessage } from '../project/project';
import { hrefFor } from '../routes';
import { call, markSaved, workErrorMessage } from '../work/work';
import { ImagePager, useOpenImageFromHash, usePagedImages } from './ImagePager';
import {
  BOX_HANDLES,
  boxHandlePoint,
  copiedShapes,
  copyShapes,
  dragBox,
  fitZoom,
  edited,
  gripAt,
  hitTest,
  insertPoint,
  midpoint,
  movePoint,
  moveShape,
  paintLine,
  removePoint,
  resizeBox,
  rleDecode,
  rleEncode,
  toSaved,
  type BoxHandle,
  type Grip,
} from './geometry';

const SAVE_DELAY_MS = 700;
const HISTORY_MAX = 50;
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
const SAVE_NOT_SENT: ForgeError = {
  code: 'BT-ENG-0400',
  message: 'the save request did not reach the engine host',
};

/**
 * BUG-02: shapes the engine host has not confirmed yet, per Project and picture. A failed save stays here, so
 * the edits survive changing picture, leaving the page or the editor being re-created, and are sent again on the
 * next save. An entry goes only when the host confirms that exact list.
 */
const unsavedByProject = new Map<string, Map<number, Shape[]>>();
/** One save at a time per Project, also across editor instances, so a status never runs ahead of the host. */
const saveQueues = new Map<string, Promise<unknown>>();

function unsavedFor(projectId: string): Map<number, Shape[]> {
  let m = unsavedByProject.get(projectId);
  if (!m) {
    m = new Map();
    unsavedByProject.set(projectId, m);
  }
  return m;
}

/** Why the last save round of each Project failed; null when it did not. */
const lastSaveError = new Map<string, ForgeError | null>();
/** Save rounds running now, over all Projects. */
let roundsRunning = 0;
/** Editors with a shape still being drawn (polygon points placed, a box being dragged, a brush / eraser stroke
 * with the mouse held): not a shape yet. */
const drawing = new Set<symbol>();
/** Listeners of the unsaved state (status bar); `stateVersion` changes whenever it may have changed. */
const stateListeners = new Set<() => void>();
let stateVersion = 0;
function notifyUnsaved(): void {
  stateVersion += 1;
  for (const l of stateListeners) l();
}

/** Tests only: start from no unsaved edits. */
export function resetUnsavedShapes(): void {
  unsavedByProject.clear();
  saveQueues.clear();
  lastSaveError.clear();
  drawing.clear();
  roundsRunning = 0;
  notifyUnsaved();
}

export interface AnnotationSaveState {
  /** Pictures with edits the engine host has not confirmed, over all Projects. */
  pictures: number;
  /** The last save of a Project with such edits failed (they are kept, not in the Project file yet). */
  failed: boolean;
  saving: boolean;
}

/** BUG-02: what is not saved yet, from the same records the save and the close guard use. */
export function annotationSaveState(): AnnotationSaveState {
  let pictures = 0;
  let failed = false;
  for (const [projectId, m] of unsavedByProject) {
    pictures += m.size;
    if (m.size > 0 && lastSaveError.get(projectId)) failed = true;
  }
  return { pictures, failed, saving: roundsRunning > 0 };
}

function subscribeUnsaved(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}
const unsavedVersion = (): number => stateVersion;

/** The status bar's view of annotation saves: it must never say saved while edits are not in the Project. */
export function useAnnotationSaveState(): AnnotationSaveState {
  useSyncExternalStore(subscribeUnsaved, unsavedVersion);
  return annotationSaveState();
}

/** BUG-02: a shape is being drawn but not finished, so it is in no save and would go with the app. */
export function hasUnfinishedShape(): boolean {
  return drawing.size > 0;
}

/** A save error in words for the user; a request that never reached the host is said as such. */
export function saveErrorMessage(error: ForgeError): string {
  if (error === SAVE_NOT_SENT)
    return t(
      'ส่งคำขอบันทึกไปยัง AI Engine ไม่ได้ ลองอีกครั้ง',
      'The save request could not be sent to the AI Engine. Try again.',
    );
  return workErrorMessage(error);
}

interface SaveRound {
  tried: number;
  lastError: ForgeError | null;
}
/** Open editors of a Project hear about every save round, whoever started it, so their status stays true. */
const saveListeners = new Set<(projectId: string, round: SaveRound) => void>();

/**
 * BUG-02: saves every picture of a Project with unconfirmed shapes, one request after another, in the Project's
 * queue. An entry is removed only when the host confirmed that exact list, so a failed save keeps the edits (they
 * are sent again on the next save) and a newer edit made during the request is not mistaken for saved.
 */
function saveRound(projectId: string, busy?: () => void): Promise<SaveRound> {
  const unsaved = unsavedFor(projectId);
  const run = async (): Promise<SaveRound> => {
    let lastError: ForgeError | null = null;
    let tried = 0;
    let confirmed = 0;
    roundsRunning += 1;
    notifyUnsaved();
    try {
      for (const [id, list] of [...unsaved]) {
        tried += 1;
        busy?.();
        let res: ForgeResult<unknown>;
        try {
          res = await call('annotation.saveShapes', { image_id: id, shapes: list.map(toSaved) });
        } catch {
          res = { ok: false, error: SAVE_NOT_SENT };
        }
        if (!res.ok) lastError = res.error;
        // Confirmed: done, unless a newer list for the same picture came in meanwhile (that one is still to save).
        else {
          confirmed += 1;
          if (unsaved.get(id) === list) unsaved.delete(id);
        }
      }
    } finally {
      roundsRunning -= 1;
      if (tried > 0) lastSaveError.set(projectId, lastError);
      // the status bar's "last saved" time follows what the host confirmed
      if (confirmed > 0) markSaved();
      notifyUnsaved();
    }
    const round = { tried, lastError };
    for (const hear of saveListeners) hear(projectId, round);
    return round;
  };
  const queued = (saveQueues.get(projectId) ?? Promise.resolve()).then(run);
  // run never rejects; the catch only keeps one broken save from stopping the queue
  saveQueues.set(
    projectId,
    queued.catch(() => undefined),
  );
  return queued;
}

/**
 * Saves a Project's unsaved shapes before work that rewrites annotations on the host (Auto Label, review of
 * suggestions): a picture's next save replaces all its shapes, so edits still waiting would undo that work.
 * Resolves true when nothing is left unsaved.
 */
export async function saveUnsavedShapes(projectId: string): Promise<boolean> {
  await saveRound(projectId);
  return unsavedFor(projectId).size === 0;
}

/** BUG-02 P0: pictures with edits the host has not confirmed, over all Projects. */
export function unsavedPictureCount(): number {
  let n = 0;
  for (const m of unsavedByProject.values()) n += m.size;
  return n;
}

export interface CloseSave {
  /** Pictures of the open Project still unsaved after the save. */
  left: number;
  /** Pictures of other Projects: they cannot be saved now (the host saves into the open Project only). */
  otherProjects: number;
  error: ForgeError | null;
}

/**
 * BUG-02 P0: before the app closes. Saves the open Project's unconfirmed edits (queued after any save already
 * running, so a save in flight is awaited, not repeated) and reports what is still unsaved. Edits of another
 * Project are never sent: picture ids belong to one Project, and the host writes into the open one.
 */
export async function saveBeforeClose(openProjectId: string | null): Promise<CloseSave> {
  let error: ForgeError | null = null;
  if (openProjectId !== null && unsavedFor(openProjectId).size > 0)
    error = (await saveRound(openProjectId)).lastError;
  const left = openProjectId === null ? 0 : unsavedFor(openProjectId).size;
  return { left, otherProjects: unsavedPictureCount() - left, error: left > 0 ? error : null };
}

/** Calls `hear(allSaved)` after every save round of the Project; returns the unsubscribe function. */
export function onShapeSaves(projectId: string, hear: (allSaved: boolean) => void): () => void {
  const listener = (id: string): void => {
    if (id === projectId) hear(unsavedFor(projectId).size === 0);
  };
  saveListeners.add(listener);
  return () => {
    saveListeners.delete(listener);
  };
}

export type Tool = 'select' | 'box' | 'polygon' | 'smart' | 'brush' | 'eraser';
type Quality = WorkMethods['annotation.quality']['result'];

/**
 * Tools a Project's task allows: Detection draws boxes only, Segmentation draws polygons and masks too.
 * `assist` (licence feature forge.annotation.ai_assist) adds BT-04.04.13 Smart Select on Segmentation.
 */
export function toolsFor(task: OpenProjectInfo['task'], assist = false): Tool[] {
  // Detection trains on boxes; a polygon there is trained as its bounding box (tight outlines are quicker to
  // draw around slanted or odd-shaped objects).
  if (task === 'detection') return ['select', 'box', 'polygon'];
  return assist
    ? ['select', 'box', 'polygon', 'smart', 'brush', 'eraser']
    : ['select', 'box', 'polygon', 'brush', 'eraser'];
}

/** The last Smart Select cut, so clicks inside its box can refine it. */
interface SmartCut {
  box: [number, number, number, number];
  include: [number, number][];
  exclude: [number, number][];
  index: number;
}

/** Grab distance for handles, in screen pixels. */
const GRIP_PX = 7;
const CURSOR: Record<BoxHandle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

/** A move / resize / point drag of the selected shape in progress. */
interface Edit {
  index: number;
  grip: Grip | { kind: 'move' };
  x: number;
  y: number;
  before: Shape[];
  changed: boolean;
}

const inside = (b: [number, number, number, number], x: number, y: number): boolean =>
  x >= b[0] && y >= b[1] && x <= b[0] + b[2] && y <= b[1] + b[3];

export function ShapeEditor({
  project,
  classes,
  assist = false,
  locked = false,
}: {
  project: OpenProjectInfo;
  classes: ProjectClass[];
  assist?: boolean;
  /** Auto Label is rewriting this Project's annotations on the host: no edit until it is done (BUG-02). */
  locked?: boolean;
}) {
  const tr = useT();
  const readOnly = project.read_only || locked;
  const tools = toolsFor(project.task, assist);
  const [filter, setFilter] = useState<ImageFilter>('all');
  const pages = usePagedImages(filter);
  const { setIndex: jumpTo } = pages;
  const openFromDataset = useCallback(
    (index: number) => {
      setFilter('all');
      jumpTo(index);
    },
    [jumpTo],
  );
  useOpenImageFromHash(true, openFromDataset);
  const { at, total, item, go: setIndex, reload: reloadList, error: listError } = pages;

  const [tool, setTool] = useState<Tool>('box');
  const [classId, setClassId] = useState<number | null>(null);
  const activeClass = classes.find((c) => c.id === classId) ?? classes[0] ?? null;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ box?: [number, number, number, number]; points?: [number, number][] }>(
    {},
  );
  /** A brush / eraser stroke with the mouse still held (it is saved when the mouse is let go). */
  const [stroking, setStroking] = useState(false);
  // BUG-02: a shape being drawn is in no save yet; the close guard asks before the app closes over it.
  const drawingNow = draft.box !== undefined || (draft.points?.length ?? 0) > 0 || stroking;
  useEffect(() => {
    if (!drawingNow) return;
    const token = Symbol('drawing');
    drawing.add(token);
    return () => {
      drawing.delete(token);
    };
  }, [drawingNow]);
  const [zoom, setZoom] = useState(1);
  /** B-12: "Fit" keeps the whole picture on screen until the user zooms by hand (follows resizes / pictures). */
  const [fit, setFit] = useState(false);
  const viewport = useRef<HTMLDivElement | null>(null);
  const [brush, setBrush] = useState(12);
  /** 'saved' only after the engine host confirmed every edit; 'failed' keeps the edits and shows why. */
  const [status, setStatus] = useState<'saved' | 'dirty' | 'saving' | 'failed'>('saved');
  const [unsavedCount, setUnsavedCount] = useState(0);
  const [error, setError] = useState<ForgeError | null>(null);
  const [quality, setQuality] = useState<Quality | null>(null);
  const [smart, setSmart] = useState<SmartCut | null>(null);
  const [smartBusy, setSmartBusy] = useState(false);
  const past = useRef<Shape[][]>([]);
  const future = useRef<Shape[][]>([]);
  const masks = useRef(new Map<Shape, Uint8Array>());
  const saveTimer = useRef<number | null>(null);
  const unsaved = useMemo(() => unsavedFor(project.id), [project.id]);
  const failed = useRef(false);
  /** The picture whose shapes are on screen; until it equals the current picture nothing can be edited. */
  const [loadedId, setLoadedId] = useState<number | null>(null);
  /**
   * Bumped on every picture change (`pictureSeq`) and also on every edit (`editSeq`). An answer that arrives after
   * either changed was asked for other shapes: applying it would put them on the wrong picture or drop the newer
   * edit, so it is discarded (Smart Select, copy from the previous picture, reloads after undo / review).
   */
  const pictureSeq = useRef(0);
  const editSeq = useRef(0);
  /**
   * 'answer': a Smart Select / copy answer was dropped because the picture or its shapes changed meanwhile.
   * 'gesture': a drag / stroke still going was dropped (the picture changed or the system cancelled the pointer).
   */
  const [dropped, setDropped] = useState<false | 'answer' | 'gesture'>(false);
  /** Every change of the shapes on screen goes through here, so late answers can tell they are stale. */
  const replaceShapes = useCallback((next: Shape[]) => {
    editSeq.current += 1;
    setShapes(next);
  }, []);
  /** Read-only / locked as of now: answers come back to callbacks of an older render, which saw it unlocked. */
  const readOnlyRef = useRef(readOnly);
  useEffect(() => {
    readOnlyRef.current = readOnly;
    // A Smart Select / copy answer started before the lock must not land after it.
    if (readOnly) editSeq.current += 1;
  }, [readOnly]);
  useEffect(() => {
    const ro = readOnlyRef;
    const seq = editSeq;
    return () => {
      // This editor is gone (e.g. remounted after Auto Label): late answers to it are dropped.
      ro.current = true;
      seq.current += 1;
    };
  }, []);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const surface = useRef<SVGSVGElement | null>(null);
  /**
   * The drag going on with the mouse held, of the tool it was begun with (choosing another tool meanwhile does not
   * change it). A brush / eraser stroke paints into `work`, copies of the masks it touches, never into the masks
   * on screen: a stroke that is dropped leaves nothing behind; `seq` is `editSeq` when it began.
   */
  const drag = useRef<{
    kind: 'box' | 'smart' | 'brush' | 'eraser';
    x: number;
    y: number;
    mask?: Shape;
    work?: Map<Shape, Uint8Array>;
    seq?: number;
  } | null>(null);
  const edit = useRef<Edit | null>(null);
  /** image pixels per screen pixel, for handle sizes and grab distance */
  const [unit, setUnit] = useState(1);

  const maskOf = useCallback((s: Shape): Uint8Array | null => {
    if (s.kind !== 'mask' || !s.mask) return null;
    let bits = masks.current.get(s);
    if (!bits) {
      bits = rleDecode(s.mask);
      masks.current.set(s, bits);
    }
    return bits;
  }, []);

  /** The status shown follows what the engine host confirmed, never what is only on screen. */
  const showStatus = useCallback(
    (busy: boolean) => {
      setUnsavedCount(unsaved.size);
      notifyUnsaved();
      setStatus(busy ? 'saving' : unsaved.size === 0 ? 'saved' : failed.current ? 'failed' : 'dirty');
    },
    [unsaved],
  );

  // Every save round of this Project, also one started outside the editor (Auto Label), updates the status.
  useEffect(() => {
    const hear = (projectId: string, round: SaveRound) => {
      if (projectId !== project.id) return;
      if (round.tried > 0) {
        failed.current = round.lastError !== null;
        setError(round.lastError);
      }
      showStatus(false);
    };
    saveListeners.add(hear);
    return () => {
      saveListeners.delete(hear);
    };
  }, [project.id, showStatus]);

  /** BUG-02: saves every picture with unconfirmed shapes (saveRound). Resolves true when nothing is left unsaved. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    await saveRound(project.id, () => {
      showStatus(true);
    });
    return unsaved.size === 0;
  }, [unsaved, showStatus, project.id]);

  // Load the picture's shapes; edits of the previous picture are saved first. Edits that could not be saved
  // stay in `unsaved` and are shown again when their picture comes back (BUG-02).
  const imageId = item?.id ?? null;
  // Right after changing picture the previous picture's shapes are still in state: editing then would save them
  // onto the new picture. Edits wait until the new picture's shapes are loaded.
  const ready = imageId !== null && loadedId === imageId;
  // B-13: the picture whose shapes could not be loaded (the "loading" notice says so instead of waiting forever).
  const [loadFailed, setLoadFailed] = useState<number | null>(null);
  const loading = imageId !== null && !ready;
  useEffect(() => {
    const state = { live: true };
    const alive = (): boolean => state.live;
    pictureSeq.current += 1;
    editSeq.current += 1;
    // B-13: a drag / move / brush stroke still going belongs to the previous picture: finishing it on this one
    // would put the previous picture's shape here (or overwrite one of this picture's shapes). It is dropped,
    // and the editor says so once the picture is on screen.
    const lost = drag.current !== null || (edit.current?.changed ?? false);
    drag.current = null;
    edit.current = null;
    void (async () => {
      await flush();
      if (!alive()) return;
      setDropped(false);
      setSelected(null);
      setDraft({});
      setSmart(null);
      past.current = [];
      future.current = [];
      if (imageId === null) {
        setShapes([]);
        setSize(null);
        setLoadedId(null);
        return;
      }
      setLoadFailed(null);
      const res = await call('annotation.shapes', { image_id: imageId });
      if (!alive()) return;
      if (!res.ok) {
        setError(res.error);
        setLoadFailed(imageId);
        return;
      }
      masks.current = new Map();
      setSize({ w: res.value.image.width, h: res.value.image.height });
      setShapes(unsaved.get(imageId) ?? res.value.shapes);
      setLoadedId(imageId);
      if (lost) setDropped('gesture');
      showStatus(false);
    })();
    return () => {
      state.live = false;
    };
  }, [imageId, flush, unsaved, showStatus]);

  // Save when the editor closes.
  useEffect(
    () => () => {
      void flush();
    },
    [flush],
  );

  const commit = useCallback(
    (next: Shape[], base: Shape[] = shapes) => {
      if (readOnly || readOnlyRef.current || imageId === null || !ready) return;
      past.current = [...past.current.slice(-HISTORY_MAX + 1), base];
      future.current = [];
      replaceShapes(next);
      setDropped(false);
      unsaved.set(imageId, next);
      showStatus(false);
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void flush().then(reloadList), SAVE_DELAY_MS);
    },
    [readOnly, imageId, ready, shapes, flush, reloadList, unsaved, showStatus, replaceShapes],
  );

  // Masks are drawn on a canvas under the vector shapes.
  const draw = useCallback(() => {
    const cv = canvas.current;
    if (!cv || !size) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(size.w, size.h);
    // A stroke going on is shown from its working copies (and its new mask), so redrawing keeps it on screen.
    const work = drag.current?.work;
    const fresh = drag.current?.mask && !shapes.includes(drag.current.mask) ? [drag.current.mask] : [];
    [...shapes, ...fresh].forEach((s, i) => {
      const bits = work?.get(s) ?? maskOf(s);
      if (!bits) return;
      const rgb = hex(classes.find((c) => c.id === s.class_id)?.color ?? '#39E6B0');
      const alpha = i === selected ? 150 : 100;
      for (let p = 0; p < bits.length; p++)
        if (bits[p]) {
          img.data[p * 4] = rgb[0];
          img.data[p * 4 + 1] = rgb[1];
          img.data[p * 4 + 2] = rgb[2];
          img.data[p * 4 + 3] = alpha;
        }
    });
    ctx.putImageData(img, 0, 0);
  }, [shapes, size, classes, selected, maskOf]);
  useEffect(draw, [draw]);

  // B-12: the zoom that shows the whole picture between the editor's toolbar and the bottom of the page area
  // (above the status bar). `scroll` first brings the toolbar to the top of the page area.
  const applyFit = useCallback(
    (scroll: boolean) => {
      const vp = viewport.current;
      if (!vp || !size) return;
      const main = vp.closest<HTMLElement>('.shell__main');
      if (scroll) vp.closest<HTMLElement>('.shape')?.scrollIntoView({ block: 'start' });
      const areaTop = main ? main.getBoundingClientRect().top : 0;
      const areaBottom = main ? areaTop + main.clientHeight : window.innerHeight;
      const cs = getComputedStyle(vp);
      const px = (v: string) => Number.parseFloat(v) || 0;
      const maxH = Number.parseFloat(cs.maxHeight);
      const top = Math.max(vp.getBoundingClientRect().top, areaTop);
      const room = Math.min(Number.isFinite(maxH) ? maxH : Infinity, areaBottom - top);
      const availH = room - px(cs.paddingTop) - px(cs.paddingBottom) - 2;
      const availW = vp.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
      setZoom(fitZoom(availW, availH, size.w, size.h));
    },
    [size],
  );
  useEffect(() => {
    if (!fit) return;
    applyFit(false); // another picture (other shape) while "Fit" is on
    const main = viewport.current?.closest('.shell__main');
    if (!main || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      applyFit(false);
    });
    ro.observe(main);
    return () => {
      ro.disconnect();
    };
  }, [fit, applyFit]);
  const zoomBy = (pick: (z: number) => number) => {
    setFit(false);
    setZoom(pick);
  };

  // Handle size follows the zoom: measure how many image pixels one screen pixel is.
  useEffect(() => {
    const el = surface.current;
    if (!el || !size) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      setUnit(w > 0 ? size.w / w : 1);
    };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [size, zoom, imageId]);

  const toImage = (e: PointerEvent<SVGSVGElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!size || r.width === 0 || r.height === 0) return [0, 0];
    const x = ((e.clientX - r.left) / r.width) * size.w;
    const y = ((e.clientY - r.top) / r.height) * size.h;
    return [Math.min(Math.max(x, 0), size.w), Math.min(Math.max(y, 0), size.h)];
  };

  /** Starts moving / resizing the selected shape when the pointer is on it; true = handled. */
  const startEdit = (e: PointerEvent<SVGSVGElement>, x: number, y: number): boolean => {
    if (readOnly || !size || selected === null || tool === 'brush' || tool === 'eraser') return false;
    if (tool === 'polygon' && (draft.points?.length ?? 0) > 0) return false;
    const shape = shapes[selected];
    const grip = gripAt(shape, x, y, GRIP_PX * unit);
    if (!shape || !grip) return false;
    if (grip.kind === 'vertex' && (e.altKey || e.shiftKey) && shape.points) {
      // Alt / Shift + click a point removes it (a polygon keeps at least 3 points).
      const pts = removePoint(shape.points, grip.index);
      if (pts !== shape.points)
        commit(shapes.map((s2, i) => (i === selected ? edited({ ...s2, points: pts }) : s2)));
      return true;
    }
    let next = shapes;
    let g: Grip = grip;
    if (grip.kind === 'midpoint' && shape.points) {
      // Clicking an edge middle adds a point there and drags it.
      next = shapes.map((s2, i) =>
        i === selected ? { ...s2, points: insertPoint(shape.points ?? [], grip.index) } : s2,
      );
      g = { kind: 'vertex', index: grip.index + 1 };
      replaceShapes(next);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    edit.current = { index: selected, grip: g, x, y, before: shapes, changed: next !== shapes };
    return true;
  };

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!size || e.button !== 0 || !ready) return;
    const [x, y] = toImage(e);
    if (startEdit(e, x, y)) return;
    if (tool === 'select') {
      const hit = hitTest(
        shapes,
        x,
        y,
        new Map(
          shapes
            .map((s, i) => [i, maskOf(s)] as const)
            .filter((p): p is [number, Uint8Array] => p[1] !== null),
        ),
        size.w,
      );
      setSelected(hit < 0 ? null : hit);
      // Drag a box / polygon to move it.
      const target = shapes[hit];
      if (hit >= 0 && !readOnly && target && target.kind !== 'mask') {
        e.currentTarget.setPointerCapture(e.pointerId);
        edit.current = { index: hit, grip: { kind: 'move' }, x, y, before: shapes, changed: false };
      }
      return;
    }
    if (readOnly || !activeClass) return;
    if (tool === 'smart' && smart && selected === smart.index && inside(smart.box, x, y)) {
      // Refine the last cut: click = part of the object, Alt / Shift + click = background.
      const p: [number, number] = [round(x), round(y)];
      const away = e.altKey || e.shiftKey;
      void runSmart(
        smart.box,
        away ? smart.include : [...smart.include, p],
        away ? [...smart.exclude, p] : smart.exclude,
        smart.index,
      );
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === 'box' || tool === 'smart') {
      drag.current = { kind: tool, x, y };
      setDraft({ box: [x, y, 0, 0] });
    } else if (tool === 'polygon') {
      setDraft((d) => ({ points: [...(d.points ?? []), [round(x), round(y)]] }));
    } else {
      // Brush paints into the selected mask of the active class, or a new one; eraser clears every mask.
      const erase = tool === 'eraser';
      const sel = selected !== null ? shapes[selected] : undefined;
      let mask: Shape | undefined;
      const work = new Map<Shape, Uint8Array>();
      if (erase) {
        for (const s of shapes) {
          const bits = maskOf(s);
          if (bits) work.set(s, bits.slice());
        }
      } else {
        const bits = sel && sel.kind === 'mask' && sel.class_id === activeClass.id ? maskOf(sel) : null;
        if (sel && bits) {
          mask = sel;
          work.set(sel, bits.slice());
        } else {
          mask = {
            class_id: activeClass.id,
            kind: 'mask',
            mask: { size: [size.h, size.w], counts: [size.w * size.h] },
          };
          work.set(mask, new Uint8Array(size.w * size.h));
        }
      }
      // A stroke is an edit: answers asked for the shapes before it (reloads, Smart Select) no longer apply.
      editSeq.current += 1;
      drag.current = {
        kind: erase ? 'eraser' : 'brush',
        x,
        y,
        work,
        seq: editSeq.current,
        ...(mask ? { mask } : {}),
      };
      setStroking(true);
      stroke(x, y, x, y);
    }
  };

  const stroke = (ax: number, ay: number, bx: number, by: number) => {
    const d = drag.current;
    if (!d?.work || !size) return;
    const erase = d.kind === 'eraser';
    for (const bits of d.work.values()) paintLine(bits, size.w, size.h, ax, ay, bx, by, brush, erase ? 0 : 1);
    // Live feedback on the canvas without re-encoding.
    const ctx = canvas.current?.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
      const rgb = hex(activeClass?.color ?? '#39E6B0');
      ctx.strokeStyle = erase ? '#000' : `rgba(${String(rgb[0])},${String(rgb[1])},${String(rgb[2])},0.55)`;
      ctx.lineWidth = brush * 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.restore();
    }
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (readOnly) return; // locked meanwhile: onUp puts the shapes back
    const ed = edit.current;
    if (ed && size) {
      const [x, y] = toImage(e);
      const orig = ed.before[ed.index];
      const cur = shapes[ed.index];
      if (!orig || !cur) return;
      let shape: Shape = cur;
      if (ed.grip.kind === 'move') shape = moveShape(orig, x - ed.x, y - ed.y, size.w, size.h);
      else if (ed.grip.kind === 'box' && orig.box)
        shape = { ...orig, box: resizeBox(orig.box, ed.grip.handle, x, y, size.w, size.h) };
      else if (ed.grip.kind === 'vertex' && cur.points)
        shape = { ...cur, points: movePoint(cur.points, ed.grip.index, x, y, size.w, size.h) };
      ed.changed = true;
      replaceShapes(shapes.map((s2, i) => (i === ed.index ? shape : s2)));
      return;
    }
    const d = drag.current;
    if (!d || !size) return;
    const [x, y] = toImage(e);
    if (d.kind === 'box' || d.kind === 'smart') setDraft({ box: dragBox(d.x, d.y, x, y, size.w, size.h) });
    else {
      stroke(d.x, d.y, x, y);
      drag.current = { ...d, x, y };
    }
  };

  /** Drops the drag / move going on and puts back what it showed; nothing of it is saved. */
  const dropGesture = (): boolean => {
    const was = edit.current;
    const going = drag.current;
    edit.current = null;
    drag.current = null;
    setStroking(false);
    setDraft({});
    if (was?.changed) replaceShapes(was.before);
    if (going?.work) draw(); // the stroke painted only on the canvas and its own copies
    return (was?.changed ?? false) || going !== null;
  };

  /** The system took the pointer away (another window, touch / pen cancel): the gesture cannot finish. */
  const onCancel = () => {
    if (dropGesture()) setDropped('gesture');
  };

  const onUp = (e: PointerEvent<SVGSVGElement>) => {
    setStroking(false);
    if (readOnly) {
      // Locked in the middle of a drag or stroke: put back what it showed, it could not be saved.
      if (dropGesture()) setDropped('answer');
      return;
    }
    const ed = edit.current;
    if (ed) {
      edit.current = null;
      const shape = shapes[ed.index];
      const box = shape?.kind === 'box' ? shape.box : undefined;
      if (!ed.changed || !shape) return;
      if (box && (box[2] < 2 || box[3] < 2)) {
        replaceShapes(ed.before); // too small: keep the box as it was
        return;
      }
      commit(
        shapes.map((s2, i) => (i === ed.index ? edited(s2) : s2)),
        ed.before,
      );
      return;
    }
    const d = drag.current;
    drag.current = null;
    if (!d || !size || !activeClass) return;
    if (d.kind === 'box') {
      const [x, y] = toImage(e);
      const box = dragBox(d.x, d.y, x, y, size.w, size.h);
      setDraft({});
      if (box[2] >= 2 && box[3] >= 2) {
        commit([...shapes, { class_id: activeClass.id, kind: 'box', box }]);
        setSelected(shapes.length);
      }
    } else if (d.kind === 'smart') {
      const [x, y] = toImage(e);
      const box = dragBox(d.x, d.y, x, y, size.w, size.h);
      setDraft({});
      if (box[2] >= 4 && box[3] >= 4) void runSmart(box, [], [], null);
    } else if (d.work) {
      // The shapes changed under the stroke (it cannot be put on them safely): drop it and say so.
      if (d.seq !== editSeq.current) {
        setDropped('gesture');
        draw();
        return;
      }
      // Encode the stroke's copies as new objects so history keeps the old ones.
      const replaced = new Map<Shape, Shape>();
      for (const [s, bits] of d.work) {
        const next: Shape = { ...s, mask: rleEncode(bits, size.w, size.h) };
        masks.current.set(next, bits);
        replaced.set(s, next);
      }
      let next = shapes.map((s) => replaced.get(s) ?? s);
      if (d.mask && !shapes.includes(d.mask)) {
        const added = replaced.get(d.mask);
        if (added) {
          next = [...next, added];
          setSelected(next.length - 1);
        }
      }
      // Fully erased masks disappear.
      next = next.filter((s) => s.kind !== 'mask' || (s.mask?.counts.length ?? 0) > 1);
      commit(next);
    }
  };

  /** BT-04.04.13: the engine host cuts the object out of the box (GrabCut) and returns a mask. */
  const runSmart = async (
    box: [number, number, number, number],
    include: [number, number][],
    exclude: [number, number][],
    replace: number | null,
  ) => {
    if (imageId === null || !activeClass || smartBusy) return;
    const seq = editSeq.current;
    setSmartBusy(true);
    const res = await call('annotation.segmentAssist', { image_id: imageId, box, include, exclude });
    setSmartBusy(false);
    // The picture changed or was edited while the host cut: this mask belongs to shapes no longer on screen.
    if (editSeq.current !== seq) {
      setDropped('answer');
      return;
    }
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    const classId = replace !== null ? (shapes[replace]?.class_id ?? activeClass.id) : activeClass.id;
    const shape: Shape = { class_id: classId, kind: 'mask', mask: res.value.mask };
    const index = replace ?? shapes.length;
    commit(replace !== null ? shapes.map((s, i) => (i === replace ? shape : s)) : [...shapes, shape]);
    setSelected(index);
    setSmart({ box, include, exclude, index });
  };

  const closePolygon = () => {
    const pts = draft.points ?? [];
    if (pts.length >= 3 && activeClass) {
      commit([...shapes, { class_id: activeClass.id, kind: 'polygon', points: pts }]);
      setSelected(shapes.length);
    }
    setDraft({});
  };

  const undo = async () => {
    if (!ready || readOnly) return; // the history still belongs to the previous picture / nothing may change
    const prev = past.current.pop();
    if (prev) {
      future.current.push(shapes);
      replaceShapes(prev);
      unsaved.set(imageId, prev);
      setSelected(null);
      await flush();
      reloadList();
      return;
    }
    // The host's own history must not run ahead of edits it has not received (they would overwrite its undo).
    if (!(await flush())) return;
    const res = await call('history.undo', {});
    if (res.ok) reloadImage();
  };
  const redo = async () => {
    if (!ready || readOnly) return;
    const next = future.current.pop();
    if (next) {
      past.current.push(shapes);
      replaceShapes(next);
      unsaved.set(imageId, next);
      await flush();
      reloadList();
      return;
    }
    if (!(await flush())) return;
    const res = await call('history.redo', {});
    if (res.ok) reloadImage();
  };
  const reloadImage = () => {
    if (imageId === null) return;
    const seq = pictureSeq.current;
    const edits = editSeq.current;
    void call('annotation.shapes', { image_id: imageId }).then((res) => {
      // Another picture, or an edit made meanwhile (it is in `unsaved` and wins): this answer is stale.
      if (res.ok && pictureSeq.current === seq && editSeq.current === edits) {
        masks.current = new Map();
        replaceShapes(res.value.shapes);
      }
    });
    reloadList();
  };

  const removeSelected = () => {
    if (selected === null) return;
    commit(shapes.filter((_, i) => i !== selected));
    setSelected(null);
  };
  const setSelectedClass = (id: number) => {
    if (selected === null || !shapes[selected]) return;
    commit(shapes.map((s, i) => (i === selected ? { ...s, class_id: id } : s)));
  };
  const copy = () => {
    copyShapes(selected !== null && shapes[selected] ? [shapes[selected]] : shapes);
  };
  const paste = (from: Shape[] = copiedShapes()) => {
    if (!size || from.length === 0) return;
    // Shapes outside this picture are clipped by the engine host; masks of a different size are skipped.
    const fits = from.filter(
      (s) => s.kind !== 'mask' || (s.mask?.size[0] === size.h && s.mask.size[1] === size.w),
    );
    commit([
      ...shapes,
      ...fits.map((s) => ({ ...toSaved(s), origin: 'manual' as const, review: 'none' as const })),
    ]);
  };
  const copyPrevious = async () => {
    const prev = pages.previous;
    if (!prev) return;
    const seq = editSeq.current;
    const res = await call('annotation.shapes', { image_id: prev.id });
    if (editSeq.current !== seq) {
      setDropped('answer'); // changed picture or edited meanwhile
      return;
    }
    if (res.ok) paste(res.value.shapes);
    else setError(res.error);
  };

  const review = async (ids: number[], verdict: 'accepted' | 'rejected') => {
    if (ids.length === 0) return;
    // Reviewing reloads the picture from the host: not while this picture's edits are still unsaved (BUG-02).
    await flush();
    if (imageId !== null && unsaved.has(imageId)) return;
    const res = await call('annotation.review', { annotation_ids: ids, review: verdict });
    if (!res.ok) setError(res.error);
    reloadImage();
  };
  const checkQuality = async () => {
    await flush();
    const res = await call('annotation.quality', {});
    if (res.ok) setQuality(res.value);
    else setError(res.error);
  };

  /** Select tool: arrow keys move the selected box / polygon (1 px, Shift 10 px). Otherwise they change picture. */
  const nudge = (key: string, step: number): boolean => {
    const shape = selected !== null ? shapes[selected] : undefined;
    if (readOnly || tool !== 'select' || !size || !shape || shape.kind === 'mask') return false;
    const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
    commit(shapes.map((s2, i) => (i === selected ? edited(moveShape(s2, dx, dy, size.w, size.h)) : s2)));
    return true;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    // With the mouse held (a drag, move or stroke going on) undo / redo / paste / delete / nudge would change the
    // shapes under it: they wait until the mouse is let go.
    const held = drag.current !== null || edit.current !== null;
    const edits =
      (mod && (k === 'z' || k === 'y' || k === 'v')) ||
      e.key === 'Delete' ||
      e.key === 'Backspace' ||
      (e.key.startsWith('Arrow') && tool === 'select' && selected !== null);
    if (held && edits) {
      e.preventDefault();
      return;
    }
    if (mod && (k === 'y' || (e.shiftKey && k === 'z'))) {
      e.preventDefault();
      void redo();
    } else if (mod && k === 'z') {
      e.preventDefault();
      void undo();
    } else if (mod && k === 'c') copy();
    else if (mod && k === 'v') paste();
    else if (/^[1-9]$/.test(e.key)) {
      const c = classes[Number(e.key) - 1];
      if (c) {
        setClassId(c.id);
        setSelectedClass(c.id);
      }
    } else if (e.key === 'Backspace' && (draft.points?.length ?? 0) > 0) {
      // drawing a polygon: take back the last point
      setDraft((d) => ({ points: (d.points ?? []).slice(0, -1) }));
    } else if (e.key === 'Delete' || e.key === 'Backspace') removeSelected();
    else if (e.key === 'Enter') closePolygon();
    else if (e.key === 'Escape') {
      setDraft({});
      setSelected(null);
    } else if (k === 'v') setTool('select');
    else if (k === 'b' && tools.includes('box')) setTool('box');
    else if (k === 'p' && tools.includes('polygon')) setTool('polygon');
    else if (k === 'm' && tools.includes('smart')) setTool('smart');
    else if (k === 'r' && tools.includes('brush')) setTool('brush');
    else if (k === 'e' && tools.includes('eraser')) setTool('eraser');
    else if (e.key === '+' || e.key === '=') zoomBy((z) => ZOOMS.find((v) => v > z) ?? z);
    else if (e.key === '-') zoomBy((z) => [...ZOOMS].reverse().find((v) => v < z) ?? z);
    else if (e.key.startsWith('Arrow') && nudge(e.key, e.shiftKey ? 10 : 1)) e.preventDefault();
    else if (e.key === 'ArrowRight') setIndex(at + 1);
    else if (e.key === 'ArrowLeft') setIndex(Math.max(at - 1, 0));
  };

  const toReview = useMemo(
    () => shapes.filter((s) => s.origin !== 'manual' && s.review === 'none' && s.id),
    [shapes],
  );
  const sel = selected !== null ? shapes[selected] : undefined;
  const colorOf = (id: number) => classes.find((c) => c.id === id)?.color ?? '#39E6B0';
  const toolLabel: Record<Tool, string> = {
    select: tr('เลือก (V)', 'Select (V)'),
    box: tr('กรอบ (B)', 'Box (B)'),
    polygon: tr('Polygon (P)', 'Polygon (P)'),
    smart: tr('เลือกอัตโนมัติ (M)', 'Smart Select (M)'),
    brush: tr('แปรง (R)', 'Brush (R)'),
    eraser: tr('ยางลบ (E)', 'Eraser (E)'),
  };

  if (classes.length === 0)
    return (
      <div className="bt-empty">
        {tr('ยังไม่มี Class เพิ่ม Class ที่หน้า', 'No Classes yet. Add Classes on the')}{' '}
        <a href={hrefFor('dataset')}>Dataset</a> {tr('ก่อน', 'page first.')}
      </div>
    );

  return (
    <div className="work annotate" data-testid="shape-editor">
      {project.read_only && (
        <div className="bt-alert bt-alert--warning" role="status">
          {readOnlyMessage(project.read_only_reason)}
        </div>
      )}
      {locked && !project.read_only && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="shape-locked">
          {tr(
            'AI กำลังเขียนคำแนะนำลง Project แก้ไขรูปได้อีกครั้งเมื่อเสร็จ',
            'The AI is writing its suggestions into the Project; editing comes back when it is done',
          )}
        </div>
      )}
      {dropped && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="shape-dropped">
          {dropped === 'gesture'
            ? tr(
                'ไม่ได้บันทึกสิ่งที่ยังวาดค้างอยู่ เพราะรูปเปลี่ยนหรือระบบยกเลิกการลากก่อนปล่อยเมาส์ วาดใหม่อีกครั้ง',
                'What you were still drawing was not saved because the picture changed or the system cancelled the drag before you let go of the mouse. Draw it again.',
              )
            : tr(
                'ไม่ได้ใส่ผลที่เพิ่งได้ เพราะรูปหรือรายการในรูปเปลี่ยนระหว่างรอ ลองอีกครั้ง',
                'The result that just came back was not added because the picture or its shapes changed meanwhile. Try again.',
              )}
        </div>
      )}
      {(error ?? listError) && (
        <div className="bt-alert bt-alert--danger" role="alert">
          {saveErrorMessage((error ?? listError) as ForgeError)}
        </div>
      )}
      <div className="work__toolbar">
        <label>
          {tr('แสดง', 'Show')}{' '}
          <select
            className="bt-input"
            value={String(filter)}
            data-testid="shape-filter"
            onChange={(e) => {
              const v = e.target.value;
              setFilter(
                v === 'all' || v === 'unlabeled' || v === 'labeled' || v === 'review' ? v : Number(v),
              );
              setIndex(0);
            }}
          >
            <option value="all">{tr('ทุกรูป', 'All images')}</option>
            <option value="unlabeled">{tr('ยังไม่มีกรอบ / Mask', 'Without shapes')}</option>
            <option value="labeled">{tr('มีกรอบ / Mask แล้ว', 'With shapes')}</option>
            <option value="review">{tr('รอตรวจ (จากโมเดล / นำเข้า)', 'To review (model / imported)')}</option>
          </select>
        </label>
        <span className="work__summary">
          {total === 0
            ? tr('ไม่มีรูป', 'No images')
            : tr(`รูปที่ ${String(at + 1)} จาก ${String(total)}`, `Image ${String(at + 1)} of ${String(total)}`)}
        </span>
        <span className="work__summary" data-testid="shape-save-status" aria-live="polite">
          {status === 'saved'
            ? tr('บันทึกแล้ว', 'Saved')
            : status === 'saving'
              ? tr('กำลังบันทึก…', 'Saving…')
              : status === 'failed'
                ? tr(
                    `บันทึกไม่สำเร็จ (${String(unsavedCount)} รูป) · การแก้ไขยังอยู่ ยังไม่ได้ลงไฟล์ Project`,
                    `Not saved (${String(unsavedCount)} image${unsavedCount === 1 ? '' : 's'}) · your edits are kept but not in the Project yet`,
                  )
                : tr('ยังไม่บันทึก', 'Unsaved')}
        </span>
        {status === 'failed' && !readOnly && (
          <button
            type="button"
            className="bt-btn bt-btn--sm bt-btn--secondary"
            data-testid="shape-save-retry"
            onClick={() => void flush().then(reloadList)}
          >
            {tr('ลองบันทึกอีกครั้ง', 'Try saving again')}
          </button>
        )}
      </div>

      {!item || !size ? (
        <div className="bt-empty" data-testid="annotation-done">
          {total === 0 && filter === 'all'
            ? tr('ยังไม่มีรูปภาพ นำเข้าที่หน้า Dataset', 'No images yet. Import them on the Dataset page.')
            : total === 0
              ? tr('ไม่มีรูปในตัวกรองนี้', 'No images in this filter')
              : tr('กำลังโหลด…', 'Loading…')}
        </div>
      ) : (
        <div className="shape" tabIndex={0} onKeyDown={onKey} data-testid="annotation-stage">
          <div className="shape__tools" role="toolbar" aria-label={tr('เครื่องมือ', 'Tools')}>
            {tools.map((t) => (
              <button
                key={t}
                type="button"
                className={`bt-btn bt-btn--sm ${tool === t ? 'bt-btn--primary' : 'bt-btn--secondary'}`}
                aria-pressed={tool === t}
                disabled={readOnly && t !== 'select'}
                data-testid={`tool-${t}`}
                onClick={() => {
                  setTool(t);
                  setDraft({});
                }}
              >
                {toolLabel[t]}
              </button>
            ))}
            {(tool === 'brush' || tool === 'eraser') && (
              <label className="shape__brush">
                {tr('ขนาด', 'Size')}
                <input
                  type="range"
                  min={1}
                  max={80}
                  value={brush}
                  onChange={(e) => {
                    setBrush(Number(e.target.value));
                  }}
                />
                {brush}px
              </label>
            )}
            {tool === 'smart' && (
              <span className="bt-caption" data-testid="smart-hint">
                {smartBusy
                  ? tr('กำลังตัดวัตถุ…', 'Cutting out…')
                  : smart
                    ? tr(
                        'คลิกในกรอบเพื่อเพิ่มส่วนของวัตถุ · Alt/Shift + คลิก เพื่อบอกว่าเป็นพื้นหลัง',
                        'Click inside the box to add to the object · Alt/Shift + click to mark background',
                      )
                    : tr('ลากกรอบรอบวัตถุหนึ่งชิ้น', 'Drag a box around one object')}
              </span>
            )}
            <span className="shape__sep" />
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              onClick={() => {
                zoomBy((z) => [...ZOOMS].reverse().find((v) => v < z) ?? z);
              }}
            >
              −
            </button>
            <span data-testid="shape-zoom">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              onClick={() => {
                zoomBy((z) => ZOOMS.find((v) => v > z) ?? z);
              }}
            >
              +
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              aria-pressed={fit}
              data-testid="zoom-fit"
              title={tr('แสดงทั้งรูปในจอ', 'Show the whole picture on screen')}
              onClick={() => {
                setFit(true);
                applyFit(true);
              }}
            >
              {tr('พอดีจอ', 'Fit')}
            </button>
            <span className="shape__sep" />
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              disabled={readOnly}
              onClick={() => void undo()}
            >
              {tr('ย้อน', 'Undo')}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              disabled={readOnly}
              onClick={() => void redo()}
            >
              {tr('ทำซ้ำ', 'Redo')}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              disabled={readOnly || at === 0 || !ready}
              data-testid="copy-previous"
              onClick={() => void copyPrevious()}
            >
              {tr('คัดลอกจากรูปก่อนหน้า', 'Copy from previous image')}
            </button>
          </div>

          <div className="shape__body">
            <div className="shape__viewport" data-testid="shape-viewport" ref={viewport} aria-busy={loading}>
              <div className="shape__canvas" style={{ width: `${String(zoom * 100)}%` }}>
                <img
                  src={imageUrl(project.id, item.id, 'full')}
                  alt={tr(`รูปที่ ${String(at + 1)}`, `Image ${String(at + 1)}`)}
                  draggable={false}
                />
                <canvas
                  ref={canvas}
                  width={size.w}
                  height={size.h}
                  className="shape__mask"
                  style={loading ? { visibility: 'hidden' } : undefined}
                />
                <svg
                  ref={surface}
                  className={`shape__svg shape__svg--${tool}`}
                  viewBox={`0 0 ${String(size.w)} ${String(size.h)}`}
                  preserveAspectRatio="none"
                  data-testid="shape-surface"
                  onPointerDown={onDown}
                  onPointerMove={onMove}
                  onPointerUp={onUp}
                  onPointerCancel={onCancel}
                  onDoubleClick={() => {
                    if (tool === 'polygon') closePolygon();
                  }}
                >
                  {(ready ? shapes : []).map((s, i) => {
                    const color = colorOf(s.class_id);
                    const dash =
                      s.origin !== 'manual' && s.origin !== undefined && s.review === 'none'
                        ? '6 4'
                        : undefined;
                    const width = i === selected ? 3 : 1.5;
                    if (s.kind === 'box' && s.box)
                      return (
                        <rect
                          key={i}
                          x={s.box[0]}
                          y={s.box[1]}
                          width={s.box[2]}
                          height={s.box[3]}
                          fill={`${color}22`}
                          stroke={color}
                          strokeWidth={width}
                          strokeDasharray={dash}
                          vectorEffect="non-scaling-stroke"
                          data-testid="shape-box"
                        />
                      );
                    if (s.kind === 'polygon' && s.points)
                      return (
                        <polygon
                          key={i}
                          points={s.points.map((p) => p.join(',')).join(' ')}
                          fill={`${color}33`}
                          stroke={color}
                          strokeWidth={width}
                          strokeDasharray={dash}
                          vectorEffect="non-scaling-stroke"
                          data-testid="shape-polygon"
                        />
                      );
                    if (s.kind === 'mask' && s.box && i === selected)
                      return (
                        <rect
                          key={i}
                          x={s.box[0]}
                          y={s.box[1]}
                          width={s.box[2]}
                          height={s.box[3]}
                          fill="none"
                          stroke={color}
                          strokeDasharray="4 3"
                          vectorEffect="non-scaling-stroke"
                        />
                      );
                    return null;
                  })}
                  {tool === 'smart' && smart && selected === smart.index && (
                    <g data-testid="smart-box">
                      <rect
                        x={smart.box[0]}
                        y={smart.box[1]}
                        width={smart.box[2]}
                        height={smart.box[3]}
                        fill="none"
                        stroke="#fff"
                        strokeDasharray="2 4"
                        vectorEffect="non-scaling-stroke"
                      />
                      {smart.include.map((p, i) => (
                        <circle
                          key={`i${String(i)}`}
                          cx={p[0]}
                          cy={p[1]}
                          r={4}
                          fill="#2e7d32"
                          stroke="#fff"
                        />
                      ))}
                      {smart.exclude.map((p, i) => (
                        <circle
                          key={`e${String(i)}`}
                          cx={p[0]}
                          cy={p[1]}
                          r={4}
                          fill="#c62828"
                          stroke="#fff"
                        />
                      ))}
                    </g>
                  )}
                  {!readOnly && sel?.kind === 'box' && sel.box && (
                    <g data-testid="shape-handles">
                      {BOX_HANDLES.map((h) => {
                        const [hx, hy] = boxHandlePoint(sel.box ?? [0, 0, 0, 0], h);
                        return (
                          <rect
                            key={h}
                            x={hx - 4 * unit}
                            y={hy - 4 * unit}
                            width={8 * unit}
                            height={8 * unit}
                            fill="#fff"
                            stroke={colorOf(sel.class_id)}
                            vectorEffect="non-scaling-stroke"
                            style={{ cursor: CURSOR[h] }}
                            data-testid={`handle-${h}`}
                          />
                        );
                      })}
                    </g>
                  )}
                  {!readOnly && sel?.kind === 'polygon' && sel.points && (
                    <g data-testid="shape-handles">
                      {sel.points.map((p, i) => {
                        const next = sel.points?.[(i + 1) % (sel.points.length || 1)] ?? p;
                        const m = midpoint(p, next);
                        return (
                          <circle
                            key={`m${String(i)}`}
                            cx={m[0]}
                            cy={m[1]}
                            r={3 * unit}
                            fill="none"
                            stroke="#fff"
                            vectorEffect="non-scaling-stroke"
                            style={{ cursor: 'copy' }}
                            data-testid="handle-mid"
                          />
                        );
                      })}
                      {sel.points.map((p, i) => (
                        <circle
                          key={`v${String(i)}`}
                          cx={p[0]}
                          cy={p[1]}
                          r={4.5 * unit}
                          fill="#fff"
                          stroke={colorOf(sel.class_id)}
                          vectorEffect="non-scaling-stroke"
                          style={{ cursor: 'move' }}
                          data-testid="handle-vertex"
                        />
                      ))}
                    </g>
                  )}
                  {draft.box && (
                    <rect
                      x={draft.box[0]}
                      y={draft.box[1]}
                      width={draft.box[2]}
                      height={draft.box[3]}
                      fill="none"
                      stroke={activeClass?.color ?? '#fff'}
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  {draft.points && (
                    <polyline
                      points={draft.points.map((p) => p.join(',')).join(' ')}
                      fill="none"
                      stroke={activeClass?.color ?? '#fff'}
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                      data-testid="shape-draft"
                    />
                  )}
                </svg>
                {loading && (
                  // B-13: until this picture's shapes are here nothing can be drawn; say so and show a wait cursor
                  // instead of ignoring the first stroke without a word.
                  <div
                    role="status"
                    data-testid="shape-loading"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      textAlign: 'center',
                      padding: '1rem',
                      cursor: loadFailed === imageId ? 'not-allowed' : 'wait',
                      background: 'rgba(5, 10, 20, 0.55)',
                      color: '#fff',
                      fontWeight: 600,
                    }}
                  >
                    {loadFailed === imageId
                      ? tr(
                          'โหลดกรอบของรูปนี้ไม่ได้ จึงยังวาดไม่ได้ ลองเปลี่ยนรูปแล้วกลับมาใหม่',
                          "This picture's shapes could not be loaded, so it cannot be edited yet. Go to another picture and back to try again.",
                        )
                      : tr('กำลังโหลดรูป… รอสักครู่ก่อนวาด', 'Loading the picture… wait a moment before drawing')}
                  </div>
                )}
              </div>
            </div>

            <aside className="shape__side">
              {!readOnly && tool !== 'smart' && (
                <p className="bt-caption shape__hint" data-testid="shape-hint">
                  {tool === 'polygon' && (draft.points?.length ?? 0) > 0
                    ? tr(
                        'คลิกเพิ่มจุด · ดับเบิลคลิกหรือ Enter เพื่อปิดรูป · Backspace ลบจุดล่าสุด · Esc ยกเลิก',
                        'Click to add points · double-click or Enter to close · Backspace removes the last point · Esc cancels',
                      )
                    : sel?.kind === 'polygon'
                      ? tr(
                          'ลากจุดเพื่อปรับรูป · คลิกจุดกลางขอบเพื่อเพิ่มจุด · Alt + คลิกจุดเพื่อลบ · เครื่องมือเลือก: ลากเพื่อย้าย, ลูกศรเลื่อน (Shift ทีละ 10px)',
                          'Drag a point to reshape · click an edge middle to add a point · Alt + click a point to remove it · Select tool: drag to move, arrows move (Shift: 10 px)',
                        )
                      : sel?.kind === 'box'
                        ? tr(
                            'ลากมุม / ขอบเพื่อปรับขนาด · เครื่องมือเลือก: ลากในกรอบเพื่อย้าย, ลูกศรเลื่อน (Shift ทีละ 10px)',
                            'Drag a corner / edge to resize · Select tool: drag inside to move, arrows move (Shift: 10 px)',
                          )
                        : tool === 'select'
                          ? tr(
                              'คลิกกรอบหรือ Polygon เพื่อเลือกและแก้ไข',
                              'Click a box or polygon to select and edit it',
                            )
                          : null}
                </p>
              )}
              <div className="annotate__classes" role="group" aria-label="Class">
                {classes.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`bt-btn bt-btn--sm ${activeClass?.id === c.id ? 'bt-btn--primary' : 'bt-btn--secondary'}`}
                    onClick={() => {
                      setClassId(c.id);
                      setSelectedClass(c.id);
                    }}
                  >
                    {i < 9 && <kbd className="dataset__key">{i + 1}</kbd>}
                    <span className="dataset__swatch" style={{ background: c.color }} aria-hidden="true" />
                    {c.name}
                  </button>
                ))}
              </div>
              <p className="work__summary" data-testid="shape-count">
                {tr(`${String(shapes.length)} รายการในรูปนี้`, `${String(shapes.length)} shapes on this image`)}
              </p>
              {tool === 'polygon' && (
                <p className="work__hint">
                  {tr(
                    'คลิกเพื่อวางจุด ดับเบิลคลิกหรือ Enter เพื่อปิดรูป Esc เพื่อยกเลิก',
                    'Click to add points; double-click or Enter closes the shape; Esc cancels.',
                  )}
                </p>
              )}
              {sel && (
                <div className="shape__selected" data-testid="shape-selected">
                  <strong>{classes.find((c) => c.id === sel.class_id)?.name ?? '?'}</strong> · {sel.kind}
                  {sel.confidence != null && ` · ${String(Math.round(sel.confidence * 100))}%`}
                  {sel.origin &&
                    sel.origin !== 'manual' &&
                    ` · ${sel.origin === 'model' ? tr('จากโมเดล', 'from model') : tr('นำเข้า', 'imported')}`}
                  <div className="annotate__nav">
                    <button
                      type="button"
                      className="bt-btn bt-btn--sm bt-btn--ghost"
                      disabled={readOnly}
                      onClick={removeSelected}
                    >
                      {tr('ลบ (Delete)', 'Delete')}
                    </button>
                    {sel.id && sel.origin !== 'manual' && (
                      <>
                        <button
                          type="button"
                          className="bt-btn bt-btn--sm bt-btn--secondary"
                          disabled={readOnly}
                          onClick={() => void review([sel.id as number], 'accepted')}
                        >
                          {tr('ยอมรับ', 'Accept')}
                        </button>
                        <button
                          type="button"
                          className="bt-btn bt-btn--sm bt-btn--ghost"
                          disabled={readOnly}
                          onClick={() => void review([sel.id as number], 'rejected')}
                        >
                          {tr('ปฏิเสธ', 'Reject')}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
              {toReview.length > 0 && (
                <button
                  type="button"
                  className="bt-btn bt-btn--sm bt-btn--secondary"
                  disabled={readOnly}
                  data-testid="accept-all"
                  onClick={() =>
                    void review(
                      toReview.map((s) => s.id as number),
                      'accepted',
                    )
                  }
                >
                  {tr(
                    `ยอมรับทั้งหมดในรูปนี้ (${String(toReview.length)})`,
                    `Accept all on this image (${String(toReview.length)})`,
                  )}
                </button>
              )}
              <button
                type="button"
                className="bt-btn bt-btn--sm bt-btn--ghost"
                data-testid="annotation-quality"
                onClick={() => void checkQuality()}
              >
                {tr('ตรวจคุณภาพการติดป้าย', 'Check annotation quality')}
              </button>
              {quality && <QualitySummary quality={quality} />}
            </aside>
          </div>

          <div className="annotate__nav">
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              disabled={at === 0}
              onClick={() => {
                setIndex(at - 1);
              }}
            >
              ← {tr('ก่อนหน้า', 'Previous')}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              disabled={at + 1 >= total}
              onClick={() => {
                setIndex(at + 1);
              }}
            >
              {tr('ถัดไป', 'Next')} →
            </button>
            <ImagePager at={at} total={total} onGo={setIndex} />
            <span className="work__hint">
              {tr(
                'คีย์ลัด: 1–9 Class · Delete ลบ · Ctrl+C / Ctrl+V คัดลอก · Ctrl+Z / Ctrl+Y ย้อน / ทำซ้ำ · + / − ซูม · ← / → เปลี่ยนรูป (เครื่องมือเลือก: ลูกศรเลื่อนกรอบ)',
                'Keys: 1–9 Class · Delete remove · Ctrl+C / Ctrl+V copy · Ctrl+Z / Ctrl+Y undo / redo · + / − zoom · ← / → change image (Select tool: arrows move the shape)',
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function QualitySummary({ quality }: { quality: Quality }) {
  const tr = useT();
  const label: Record<string, string> = {
    tiny: tr('กรอบเล็กมาก', 'Very small shapes'),
    outside: tr('เกินขอบรูป', 'Outside the image'),
    duplicate: tr('ซ้อนทับกันเกือบทั้งหมด', 'Near-duplicate shapes'),
    no_shapes: tr('รูปที่ยังไม่มีกรอบ / Mask', 'Images without shapes'),
    unlabeled: tr('รูปที่ยังไม่ติดป้าย', 'Unlabeled images'),
  };
  const entries = Object.entries(quality.counts).filter(([, n]) => n > 0);
  return (
    <div className="shape__quality" data-testid="annotation-quality-result">
      {entries.length === 0 ? (
        <span>{tr('ไม่พบปัญหา', 'No issues found')}</span>
      ) : (
        <ul>
          {entries.map(([k, n]) => (
            <li key={k}>
              {label[k] ?? k}: {n}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const round = (v: number): number => Math.round(v * 100) / 100;

function hex(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return [57, 230, 176];
  const [, r = '39', g = 'e6', b = 'b0'] = m;
  return [parseInt(r, 16), parseInt(g, 16), parseInt(b, 16)];
}
