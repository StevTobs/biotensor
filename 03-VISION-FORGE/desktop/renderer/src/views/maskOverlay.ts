/**
 * B-07: the masks an Instance Segmentation model predicted (engine `predict`, row-major run lengths in the tested
 * picture's pixels) as one see-through picture, drawn over the tested picture in the same picture-pixel space as
 * the boxes, so masks and boxes stay on the object whatever size the preview is shown at.
 */
import type { Rle } from '../../../shared/ipc';
import { rleDecode } from '../annotate/geometry';

/** One colour per object, by its place in the result list, the same for its box: as many as results shown (10). */
type Rgb = readonly [number, number, number];
export const MASK_COLORS: readonly Rgb[] = [
  [34, 211, 238],
  [250, 204, 21],
  [244, 114, 182],
  [74, 222, 128],
  [251, 146, 60],
  [167, 139, 250],
  [255, 255, 255],
  [239, 68, 68],
  [20, 184, 166],
  [132, 204, 22],
];

/** The colour of the i-th object's mask and box. */
export function maskColor(i: number): Rgb {
  return MASK_COLORS[i % MASK_COLORS.length] ?? [34, 211, 238];
}

/** The i-th object's colour for CSS / SVG / canvas. */
export function maskCss(i: number): string {
  const [r, g, b] = maskColor(i);
  return `rgb(${String(r)} ${String(g)} ${String(b)})`;
}

/** RGBA pixels (width x height), the i-th object's mask in colour i at `alpha`. Objects without a mask and masks
 *  of another size are skipped. */
export function maskPixels(
  masks: readonly (Rle | undefined)[],
  width: number,
  height: number,
  alpha = 110,
): Uint8ClampedArray<ArrayBuffer> {
  const px = new Uint8ClampedArray(new ArrayBuffer(width * height * 4));
  masks.forEach((rle, i) => {
    if (!rle || rle.size[0] !== height || rle.size[1] !== width) return;
    const bits = rleDecode(rle);
    const [r, g, b] = maskColor(i);
    for (let p = 0; p < bits.length; p++) {
      if (!bits[p]) continue;
      const o = p * 4;
      px[o] = r;
      px[o + 1] = g;
      px[o + 2] = b;
      px[o + 3] = alpha;
    }
  });
  return px;
}

/** The masks as a PNG data URL, or null when there is none (or no 2D canvas, e.g. in unit tests). */
export function maskImageUrl(
  masks: readonly (Rle | undefined)[],
  width: number,
  height: number,
): string | null {
  if (!masks.some(Boolean) || width <= 0 || height <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let ctx: CanvasRenderingContext2D | null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    return null; // no 2D canvas here (unit tests)
  }
  if (!ctx) return null;
  ctx.putImageData(new ImageData(maskPixels(masks, width, height), width, height), 0, 0);
  return canvas.toDataURL('image/png');
}
