/**
 * Drawing results over a frame, and the confidence filter. Pure functions (canvas passed in), unit tested.
 * Results arrive decoded down to a low score (0.05) so the slider can hide or show them without running the model
 * again; coordinates are in the original picture's pixels and are scaled to the frame on screen.
 */
import type { Detection, InferResult, Rle } from '../../shared/ipc';

export const PALETTE = [
  '#e6194b',
  '#3cb44b',
  '#4363d8',
  '#f58231',
  '#911eb4',
  '#46f0f0',
  '#f032e6',
  '#bcf60c',
];

export function visible(results: readonly Detection[], threshold: number): Detection[] {
  return results.filter((r) => r.score >= threshold);
}

export function colorFor(
  d: Pick<Detection, 'class_id' | 'class_name'>,
  colors: Record<string, string | undefined>,
): string {
  const c = colors[d.class_name];
  return c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : (PALETTE[d.class_id % PALETTE.length] ?? '#e6194b');
}

/** Row-major run lengths, first run = background (same format as the Runtime and Vision Forge). */
export function decodeRle(rle: Rle): Uint8Array {
  const [h, w] = rle.size;
  const out = new Uint8Array(Math.max(0, h * w));
  let pos = 0;
  let val = 0;
  for (const c of rle.counts) {
    if (val === 1) out.fill(1, pos, Math.min(out.length, pos + c));
    pos += c;
    val = 1 - val;
  }
  return out;
}

export function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

export interface Summary {
  label: string;
  count: number;
  best: number;
}

/** Per class: how many shown and the best score (for the results list). */
export function summarize(results: readonly Detection[]): Summary[] {
  const by = new Map<string, Summary>();
  for (const r of results) {
    const s = by.get(r.class_name) ?? { label: r.class_name, count: 0, best: 0 };
    s.count += 1;
    s.best = Math.max(s.best, r.score);
    by.set(r.class_name, s);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.best - a.best);
}

/**
 * Draws masks, boxes and labels for the visible results. `ctx` is sized to the displayed frame;
 * `result.image` gives the original size so boxes are scaled.
 */
export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  result: InferResult,
  threshold: number,
  colors: Record<string, string | undefined>,
  task: string,
): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const sx = W / result.image.w;
  const sy = H / result.image.h;
  const shown = visible(result.results, threshold);
  if (task === 'classification') {
    const top = shown[0];
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, 0, W, 34);
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 18px "IBM Plex Sans Thai", sans-serif';
    ctx.fillText(top ? `${top.class_name}  ${(top.score * 100).toFixed(1)}%` : 'ไม่ถึงเกณฑ์ความมั่นใจ', 10, 23);
    return;
  }
  for (const d of shown) {
    if (!d.mask_rle) continue;
    const [mh, mw] = d.mask_rle.size;
    if (mh <= 0 || mw <= 0) continue;
    const mask = decodeRle(d.mask_rle);
    const [r, g, b] = rgb(colorFor(d, colors));
    const img = new ImageData(mw, mh);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 110;
    }
    const off = document.createElement('canvas');
    off.width = mw;
    off.height = mh;
    off.getContext('2d')?.putImageData(img, 0, 0);
    ctx.drawImage(off, 0, 0, W, H);
  }
  ctx.font = '600 13px "IBM Plex Sans Thai", sans-serif';
  ctx.lineWidth = Math.max(2, W / 400);
  for (const d of shown) {
    if (!d.box) continue;
    const [x, y, w, h] = d.box;
    const c = colorFor(d, colors);
    ctx.strokeStyle = c;
    ctx.strokeRect(x * sx, y * sy, w * sx, h * sy);
    const label = `${d.class_name} ${(d.score * 100).toFixed(0)}%`;
    const tw = ctx.measureText(label).width + 8;
    const ty = Math.max(0, y * sy - 18);
    ctx.fillStyle = c;
    ctx.fillRect(x * sx, ty, tw, 18);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x * sx + 4, ty + 13);
  }
}
