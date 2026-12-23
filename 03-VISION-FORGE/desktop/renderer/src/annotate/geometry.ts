/**
 * Shape helpers for the annotation editor (BT-04.04): mask run-length encoding (the same format as the engine
 * host: row-major runs, first run is background), brush painting and hit tests. Pure functions, unit tested.
 */
import type { Rle, Shape } from '../../../shared/ipc';

export function rleEncode(bits: Uint8Array, width: number, height: number): Rle {
  const counts: number[] = [];
  let run = 0;
  let value = 0;
  for (let i = 0; i < width * height; i++) {
    const b = bits[i] ? 1 : 0;
    if (b !== value) {
      counts.push(run);
      run = 0;
      value = b;
    }
    run++;
  }
  counts.push(run);
  return { size: [height, width], counts };
}

export function rleDecode(rle: Rle): Uint8Array {
  const [h, w] = rle.size;
  const out = new Uint8Array(w * h);
  let pos = 0;
  let value = 0;
  for (const c of rle.counts) {
    if (value) out.fill(1, pos, Math.min(pos + c, out.length));
    pos += c;
    value ^= 1;
  }
  return out;
}

/** Paints (value 1) or erases (value 0) a filled circle into a mask bitmap. */
export function paintCircle(
  bits: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  value: 0 | 1,
): void {
  const r = Math.max(0.5, radius);
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(height - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) bits[y * width + x] = value;
    }
}

/** Paints a stroke from (ax, ay) to (bx, by) as overlapping circles. */
export function paintLine(
  bits: Uint8Array,
  width: number,
  height: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  radius: number,
  value: 0 | 1,
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(1, radius / 2)));
  for (let i = 0; i <= steps; i++)
    paintCircle(
      bits,
      width,
      height,
      ax + ((bx - ax) * i) / steps,
      ay + ((by - ay) * i) / steps,
      radius,
      value,
    );
}

export function pointInPolygon(x: number, y: number, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (!a || !b) continue;
    const [xi, yi] = a;
    const [xj, yj] = b;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Index of the top-most shape under the point, or -1. Masks are hit by their pixels. */
export function hitTest(
  shapes: Shape[],
  x: number,
  y: number,
  masks: Map<number, Uint8Array>,
  width: number,
): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (!s) continue;
    if (s.kind === 'box' && s.box) {
      const [bx, by, bw, bh] = s.box;
      if (x >= bx && x <= bx + bw && y >= by && y <= by + bh) return i;
    } else if (s.kind === 'polygon' && s.points && pointInPolygon(x, y, s.points)) return i;
    else if (s.kind === 'mask') {
      const bits = masks.get(i);
      if (bits && bits[Math.floor(y) * width + Math.floor(x)]) return i;
    }
  }
  return -1;
}

/** Normalises a dragged rectangle (any direction) and clips it to the image. */
export function dragBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  width: number,
  height: number,
): [number, number, number, number] {
  const x1 = Math.max(0, Math.min(ax, bx));
  const y1 = Math.max(0, Math.min(ay, by));
  const x2 = Math.min(width, Math.max(ax, bx));
  const y2 = Math.min(height, Math.max(ay, by));
  return [round(x1), round(y1), round(x2 - x1), round(y2 - y1)];
}

const round = (v: number): number => Math.round(v * 100) / 100;

/** Shape as the engine host expects it on save (no ids, no derived box for masks). */
export function toSaved(s: Shape): Shape {
  const out: Shape = {
    class_id: s.class_id,
    kind: s.kind,
    origin: s.origin ?? 'manual',
    confidence: s.confidence ?? null,
    review: s.review ?? 'none',
  };
  if (s.kind === 'box' && s.box) out.box = s.box;
  if (s.kind === 'polygon' && s.points) out.points = s.points;
  if (s.kind === 'mask' && s.mask) out.mask = s.mask;
  return out;
}

/** Copy / paste between pictures while the app is open. */
let clipboard: Shape[] = [];
export function copyShapes(shapes: Shape[]): void {
  clipboard = shapes.map(toSaved);
}
export function copiedShapes(): Shape[] {
  return clipboard;
}

// ---------------------------------------------------------------- editing a box / polygon (select, resize, move)

/** Box handles: corners and edge middles. */
export type BoxHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const BOX_HANDLES: BoxHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function boxHandlePoint(box: [number, number, number, number], h: BoxHandle): [number, number] {
  const [x, y, w, hh] = box;
  const cx = h.includes('w') ? x : h.includes('e') ? x + w : x + w / 2;
  const cy = h.includes('n') ? y : h.includes('s') ? y + hh : y + hh / 2;
  return [cx, cy];
}

/** What is under the pointer on the selected shape: a box handle, a polygon point or a polygon edge middle. */
export type Grip =
  | { kind: 'box'; handle: BoxHandle }
  | { kind: 'vertex'; index: number }
  | { kind: 'midpoint'; index: number };

/** `reach` is the grab distance in image pixels (a few screen pixels at the current zoom). */
export function gripAt(shape: Shape | undefined, x: number, y: number, reach: number): Grip | null {
  if (!shape) return null;
  const near = (p: [number, number]) => Math.hypot(p[0] - x, p[1] - y) <= reach;
  if (shape.kind === 'box' && shape.box) {
    const box = shape.box;
    const hit = BOX_HANDLES.find((h) => near(boxHandlePoint(box, h)));
    return hit ? { kind: 'box', handle: hit } : null;
  }
  if (shape.kind === 'polygon' && shape.points) {
    const pts = shape.points;
    const v = pts.findIndex((p) => near(p));
    if (v >= 0) return { kind: 'vertex', index: v };
    const m = pts.findIndex((p, i) => near(midpoint(p, pts[(i + 1) % pts.length] ?? p)));
    if (m >= 0) return { kind: 'midpoint', index: m };
  }
  return null;
}

export function midpoint(a: [number, number], b: [number, number]): [number, number] {
  return [round((a[0] + b[0]) / 2), round((a[1] + b[1]) / 2)];
}

/** The box after dragging one handle to (x, y); flips over cleanly and stays inside the image. */
export function resizeBox(
  box: [number, number, number, number],
  handle: BoxHandle,
  x: number,
  y: number,
  width: number,
  height: number,
): [number, number, number, number] {
  let x1 = box[0];
  let y1 = box[1];
  let x2 = box[0] + box[2];
  let y2 = box[1] + box[3];
  if (handle.includes('w')) x1 = x;
  if (handle.includes('e')) x2 = x;
  if (handle.includes('n')) y1 = y;
  if (handle.includes('s')) y2 = y;
  return dragBox(x1, y1, x2, y2, width, height);
}

/** The shape moved by (dx, dy), kept inside the image. Masks are not moved. */
export function moveShape(shape: Shape, dx: number, dy: number, width: number, height: number): Shape {
  if (shape.kind === 'box' && shape.box) {
    const [x, y, w, h] = shape.box;
    const nx = Math.min(Math.max(x + dx, 0), Math.max(width - w, 0));
    const ny = Math.min(Math.max(y + dy, 0), Math.max(height - h, 0));
    return { ...shape, box: [round(nx), round(ny), w, h] };
  }
  if (shape.kind === 'polygon' && shape.points) {
    const xs = shape.points.map((p) => p[0]);
    const ys = shape.points.map((p) => p[1]);
    const ddx = Math.min(Math.max(dx, -Math.min(...xs)), width - Math.max(...xs));
    const ddy = Math.min(Math.max(dy, -Math.min(...ys)), height - Math.max(...ys));
    return { ...shape, points: shape.points.map(([px, py]) => [round(px + ddx), round(py + ddy)]) };
  }
  return shape;
}

/** Polygon with point `index` at (x, y), inside the image. */
export function movePoint(
  points: [number, number][],
  index: number,
  x: number,
  y: number,
  width: number,
  height: number,
): [number, number][] {
  const p: [number, number] = [
    round(Math.min(Math.max(x, 0), width)),
    round(Math.min(Math.max(y, 0), height)),
  ];
  return points.map((q, i) => (i === index ? p : q));
}

/** A new point in the middle of edge `index` (between point index and the next one). */
export function insertPoint(points: [number, number][], index: number): [number, number][] {
  const a = points[index];
  const b = points[(index + 1) % points.length];
  if (!a || !b) return points;
  return [...points.slice(0, index + 1), midpoint(a, b), ...points.slice(index + 1)];
}

/** Without point `index`; a polygon keeps at least 3 points. */
export function removePoint(points: [number, number][], index: number): [number, number][] {
  return points.length > 3 ? points.filter((_, i) => i !== index) : points;
}

/** Edited by a person: a model / imported suggestion counts as checked (accepted). */
export function edited(shape: Shape): Shape {
  return shape.origin && shape.origin !== 'manual' && shape.review === 'none'
    ? { ...shape, review: 'accepted' }
    : shape;
}

/**
 * B-12 "Fit": the zoom (share of the viewport width the picture takes) that shows the whole picture inside
 * `availW` x `availH` screen pixels, keeping its aspect ratio. Never wider than the viewport (1), never under 10%.
 */
export function fitZoom(availW: number, availH: number, imageW: number, imageH: number): number {
  if (!(availW > 0 && availH > 0 && imageW > 0 && imageH > 0)) return 1;
  const z = Math.min(1, (availH * imageW) / (availW * imageH));
  return Math.max(0.1, Math.floor(z * 1000) / 1000);
}
