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
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  imageUrl,
  type ProjectClass,
  type ForgeError,
  type ImageFilter,
  type OpenProjectInfo,
  type Shape,
  type WorkMethods,
} from '../../../shared/ipc';
import { useT } from '../i18n';
import { readOnlyMessage } from '../project/project';
import { hrefFor } from '../routes';
import { call, useLoad, workErrorMessage } from '../work/work';
import {
  BOX_HANDLES,
  boxHandlePoint,
  copiedShapes,
  copyShapes,
  dragBox,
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

const BATCH = 200;
const SAVE_DELAY_MS = 700;
const HISTORY_MAX = 50;
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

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

const hasPending = (ref: { current: unknown }): boolean => ref.current !== null;
const inside = (b: [number, number, number, number], x: number, y: number): boolean =>
  x >= b[0] && y >= b[1] && x <= b[0] + b[2] && y <= b[1] + b[3];

export function ShapeEditor({
  project,
  classes,
  assist = false,
}: {
  project: OpenProjectInfo;
  classes: ProjectClass[];
  assist?: boolean;
}) {
  const tr = useT();
  const readOnly = project.read_only;
  const tools = toolsFor(project.task, assist);
  const [filter, setFilter] = useState<ImageFilter>('all');
  const [index, setIndex] = useState(0);
  const listImages = useCallback(() => call('dataset.list', { offset: 0, limit: BATCH, filter }), [filter]);
  const { value: list, error: listError, reload: reloadList } = useLoad(listImages);
  const items = list?.items ?? [];
  const at = Math.max(0, Math.min(index, items.length - 1));
  const item = items[at] ?? null;

  const [tool, setTool] = useState<Tool>('box');
  const [classId, setClassId] = useState<number | null>(null);
  const activeClass = classes.find((c) => c.id === classId) ?? classes[0] ?? null;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ box?: [number, number, number, number]; points?: [number, number][] }>(
    {},
  );
  const [zoom, setZoom] = useState(1);
  const [brush, setBrush] = useState(12);
  const [status, setStatus] = useState<'saved' | 'dirty' | 'saving'>('saved');
  const [error, setError] = useState<ForgeError | null>(null);
  const [quality, setQuality] = useState<Quality | null>(null);
  const [smart, setSmart] = useState<SmartCut | null>(null);
  const [smartBusy, setSmartBusy] = useState(false);
  const past = useRef<Shape[][]>([]);
  const future = useRef<Shape[][]>([]);
  const masks = useRef(new Map<Shape, Uint8Array>());
  const saveTimer = useRef<number | null>(null);
  const pending = useRef<{ imageId: number; shapes: Shape[] } | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const surface = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ x: number; y: number; mask?: Shape; erase?: boolean } | null>(null);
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

  const flush = useCallback(async () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const job = pending.current;
    if (!job) return;
    pending.current = null;
    setStatus('saving');
    const res = await call('annotation.saveShapes', {
      image_id: job.imageId,
      shapes: job.shapes.map(toSaved),
    });
    if (!res.ok) {
      setError(res.error);
      setStatus('dirty');
      return;
    }
    setError(null);
    setStatus(hasPending(pending) ? 'dirty' : 'saved');
  }, []);

  // Load the picture's shapes; pending edits of the previous picture are saved first.
  const imageId = item?.id ?? null;
  useEffect(() => {
    const state = { live: true };
    const alive = (): boolean => state.live;
    void (async () => {
      await flush();
      if (!alive()) return;
      setSelected(null);
      setDraft({});
      setSmart(null);
      past.current = [];
      future.current = [];
      if (imageId === null) {
        setShapes([]);
        setSize(null);
        return;
      }
      const res = await call('annotation.shapes', { image_id: imageId });
      if (!alive()) return;
      if (!res.ok) {
        setError(res.error);
        return;
      }
      masks.current = new Map();
      setSize({ w: res.value.image.width, h: res.value.image.height });
      setShapes(res.value.shapes);
      setStatus('saved');
    })();
    return () => {
      state.live = false;
    };
  }, [imageId, flush]);

  // Save when the editor closes.
  useEffect(
    () => () => {
      void flush();
    },
    [flush],
  );

  const commit = useCallback(
    (next: Shape[], base: Shape[] = shapes) => {
      if (readOnly || imageId === null) return;
      past.current = [...past.current.slice(-HISTORY_MAX + 1), base];
      future.current = [];
      setShapes(next);
      pending.current = { imageId, shapes: next };
      setStatus('dirty');
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void flush().then(reloadList), SAVE_DELAY_MS);
    },
    [readOnly, imageId, shapes, flush, reloadList],
  );

  // Masks are drawn on a canvas under the vector shapes.
  const draw = useCallback(() => {
    const cv = canvas.current;
    if (!cv || !size) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(size.w, size.h);
    shapes.forEach((s, i) => {
      const bits = maskOf(s);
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
      setShapes(next);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    edit.current = { index: selected, grip: g, x, y, before: shapes, changed: next !== shapes };
    return true;
  };

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!size || e.button !== 0) return;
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
      drag.current = { x, y };
      setDraft({ box: [x, y, 0, 0] });
    } else if (tool === 'polygon') {
      setDraft((d) => ({ points: [...(d.points ?? []), [round(x), round(y)]] }));
    } else {
      // Brush paints into the selected mask of the active class, or a new one; eraser clears every mask.
      const erase = tool === 'eraser';
      const sel = selected !== null ? shapes[selected] : undefined;
      let mask: Shape | undefined;
      if (!erase) {
        if (sel && sel.kind === 'mask' && sel.class_id === activeClass.id) mask = sel;
        else {
          mask = {
            class_id: activeClass.id,
            kind: 'mask',
            mask: { size: [size.h, size.w], counts: [size.w * size.h] },
          };
          masks.current.set(mask, new Uint8Array(size.w * size.h));
        }
      }
      drag.current = mask ? { x, y, mask, erase } : { x, y, erase };
      stroke(x, y, x, y);
    }
  };

  const stroke = (ax: number, ay: number, bx: number, by: number) => {
    const d = drag.current;
    if (!d || !size) return;
    const targets = d.erase ? shapes.filter((s) => s.kind === 'mask') : d.mask ? [d.mask] : [];
    for (const s of targets) {
      const bits = maskOf(s) ?? masks.current.get(s);
      if (bits) paintLine(bits, size.w, size.h, ax, ay, bx, by, brush, d.erase ? 0 : 1);
    }
    // Live feedback on the canvas without re-encoding.
    const ctx = canvas.current?.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.globalCompositeOperation = d.erase ? 'destination-out' : 'source-over';
      const rgb = hex(activeClass?.color ?? '#39E6B0');
      ctx.strokeStyle = d.erase ? '#000' : `rgba(${String(rgb[0])},${String(rgb[1])},${String(rgb[2])},0.55)`;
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
      setShapes(shapes.map((s2, i) => (i === ed.index ? shape : s2)));
      return;
    }
    const d = drag.current;
    if (!d || !size) return;
    const [x, y] = toImage(e);
    if (tool === 'box' || tool === 'smart') setDraft({ box: dragBox(d.x, d.y, x, y, size.w, size.h) });
    else if (tool === 'brush' || tool === 'eraser') {
      stroke(d.x, d.y, x, y);
      drag.current = { ...d, x, y };
    }
  };

  const onUp = (e: PointerEvent<SVGSVGElement>) => {
    const ed = edit.current;
    if (ed) {
      edit.current = null;
      const shape = shapes[ed.index];
      const box = shape?.kind === 'box' ? shape.box : undefined;
      if (!ed.changed || !shape) return;
      if (box && (box[2] < 2 || box[3] < 2)) {
        setShapes(ed.before); // too small: keep the box as it was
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
    if (tool === 'box') {
      const [x, y] = toImage(e);
      const box = dragBox(d.x, d.y, x, y, size.w, size.h);
      setDraft({});
      if (box[2] >= 2 && box[3] >= 2) {
        commit([...shapes, { class_id: activeClass.id, kind: 'box', box }]);
        setSelected(shapes.length);
      }
    } else if (tool === 'smart') {
      const [x, y] = toImage(e);
      const box = dragBox(d.x, d.y, x, y, size.w, size.h);
      setDraft({});
      if (box[2] >= 4 && box[3] >= 4) void runSmart(box, [], [], null);
    } else if (tool === 'brush' || tool === 'eraser') {
      // Re-encode touched masks as new objects so history keeps the old ones.
      const touched = d.erase ? shapes.filter((s) => s.kind === 'mask') : d.mask ? [d.mask] : [];
      const replaced = new Map<Shape, Shape>();
      for (const s of touched) {
        const bits = masks.current.get(s);
        if (!bits) continue;
        const next: Shape = { ...s, mask: rleEncode(bits, size.w, size.h) };
        masks.current.set(next, bits.slice());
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
      // The touched bitmaps were painted in place: restore the history copies.
      for (const [old] of replaced) masks.current.delete(old);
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
    setSmartBusy(true);
    const res = await call('annotation.segmentAssist', { image_id: imageId, box, include, exclude });
    setSmartBusy(false);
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
    const prev = past.current.pop();
    if (prev && imageId !== null) {
      future.current.push(shapes);
      setShapes(prev);
      pending.current = { imageId, shapes: prev };
      setSelected(null);
      await flush();
      reloadList();
      return;
    }
    const res = await call('history.undo', {});
    if (res.ok) reloadImage();
  };
  const redo = async () => {
    const next = future.current.pop();
    if (next && imageId !== null) {
      past.current.push(shapes);
      setShapes(next);
      pending.current = { imageId, shapes: next };
      await flush();
      reloadList();
      return;
    }
    const res = await call('history.redo', {});
    if (res.ok) reloadImage();
  };
  const reloadImage = () => {
    if (imageId === null) return;
    void call('annotation.shapes', { image_id: imageId }).then((res) => {
      if (res.ok) {
        masks.current = new Map();
        setShapes(res.value.shapes);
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
    const prev = items[at - 1];
    if (!prev) return;
    const res = await call('annotation.shapes', { image_id: prev.id });
    if (res.ok) paste(res.value.shapes);
    else setError(res.error);
  };

  const review = async (ids: number[], verdict: 'accepted' | 'rejected') => {
    if (ids.length === 0) return;
    await flush();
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
    else if (e.key === '+' || e.key === '=') setZoom((z) => ZOOMS.find((v) => v > z) ?? z);
    else if (e.key === '-') setZoom((z) => [...ZOOMS].reverse().find((v) => v < z) ?? z);
    else if (e.key.startsWith('Arrow') && nudge(e.key, e.shiftKey ? 10 : 1)) e.preventDefault();
    else if (e.key === 'ArrowRight') setIndex(Math.min(at + 1, Math.max(items.length - 1, 0)));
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
      {readOnly && (
        <div className="bt-alert bt-alert--warning" role="status">
          {readOnlyMessage(project.read_only_reason)}
        </div>
      )}
      {(error ?? listError) && (
        <div className="bt-alert bt-alert--danger" role="alert">
          {workErrorMessage((error ?? listError) as ForgeError)}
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
          {items.length === 0
            ? tr('ไม่มีรูป', 'No images')
            : tr(
                `รูปที่ ${String(at + 1)} จาก ${String(list?.total ?? 0)}`,
                `Image ${String(at + 1)} of ${String(list?.total ?? 0)}`,
              )}
        </span>
        <span className="work__summary" data-testid="shape-save-status" aria-live="polite">
          {status === 'saved'
            ? tr('บันทึกแล้ว', 'Saved')
            : status === 'saving'
              ? tr('กำลังบันทึก…', 'Saving…')
              : tr('ยังไม่บันทึก', 'Unsaved')}
        </span>
      </div>

      {!item || !size ? (
        <div className="bt-empty" data-testid="annotation-done">
          {items.length === 0 && filter === 'all'
            ? tr('ยังไม่มีรูปภาพ นำเข้าที่หน้า Dataset', 'No images yet. Import them on the Dataset page.')
            : items.length === 0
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
                setZoom((z) => [...ZOOMS].reverse().find((v) => v < z) ?? z);
              }}
            >
              −
            </button>
            <span data-testid="shape-zoom">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              onClick={() => {
                setZoom((z) => ZOOMS.find((v) => v > z) ?? z);
              }}
            >
              +
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--sm bt-btn--ghost"
              onClick={() => {
                setZoom(1);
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
              disabled={readOnly || at === 0}
              data-testid="copy-previous"
              onClick={() => void copyPrevious()}
            >
              {tr('คัดลอกจากรูปก่อนหน้า', 'Copy from previous image')}
            </button>
          </div>

          <div className="shape__body">
            <div className="shape__viewport" data-testid="shape-viewport">
              <div className="shape__canvas" style={{ width: `${String(zoom * 100)}%` }}>
                <img
                  src={imageUrl(project.id, item.id, 'full')}
                  alt={tr(`รูปที่ ${String(at + 1)}`, `Image ${String(at + 1)}`)}
                  draggable={false}
                />
                <canvas ref={canvas} width={size.w} height={size.h} className="shape__mask" />
                <svg
                  ref={surface}
                  className={`shape__svg shape__svg--${tool}`}
                  viewBox={`0 0 ${String(size.w)} ${String(size.h)}`}
                  preserveAspectRatio="none"
                  data-testid="shape-surface"
                  onPointerDown={onDown}
                  onPointerMove={onMove}
                  onPointerUp={onUp}
                  onDoubleClick={() => {
                    if (tool === 'polygon') closePolygon();
                  }}
                >
                  {shapes.map((s, i) => {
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
              disabled={at + 1 >= items.length}
              onClick={() => {
                setIndex(at + 1);
              }}
            >
              {tr('ถัดไป', 'Next')} →
            </button>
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
