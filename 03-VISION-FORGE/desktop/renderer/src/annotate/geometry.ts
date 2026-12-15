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
