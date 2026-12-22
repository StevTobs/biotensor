/**
 * B-07: the predicted masks become see-through pixels at exactly their own positions, each object in its own colour,
 * objects without a mask (or with a mask of another size) leave no pixels.
 */
import { describe, expect, it } from 'vitest';
import { rleEncode } from '../../renderer/src/annotate/geometry';
import { MASK_COLORS, maskImageUrl, maskPixels } from '../../renderer/src/views/maskOverlay';

const W = 6;
const H = 4;
/** A mask with the given (x, y) pixels set. */
function mask(on: [number, number][]) {
  const bits = new Uint8Array(W * H);
  for (const [x, y] of on) bits[y * W + x] = 1;
  return rleEncode(bits, W, H);
}
const at = (px: Uint8ClampedArray, x: number, y: number) =>
  Array.from(px.slice((y * W + x) * 4, (y * W + x) * 4 + 4));

describe('mask overlay pixels', () => {
  it('colours only the mask pixels, each object in its own colour, and keeps the order of the results', () => {
    const first = mask([
      [0, 0],
      [1, 0],
      [0, 1],
    ]); // an L, not a box
    const third = mask([[5, 3]]);
    const px = maskPixels([first, undefined, third], W, H, 100);
    expect(at(px, 0, 0)).toEqual([...MASK_COLORS[0]!, 100]);
    expect(at(px, 0, 1)).toEqual([...MASK_COLORS[0]!, 100]);
    expect(at(px, 1, 1)).toEqual([0, 0, 0, 0]); // inside the L's box, outside the L
    expect(at(px, 5, 3)).toEqual([...MASK_COLORS[2]!, 100]); // third result: third colour
    const lit = Array.from({ length: W * H }, (_, p) => px[p * 4 + 3]).filter((a) => a !== 0);
    expect(lit).toHaveLength(4);
  });

  it('skips a mask whose size is not the picture size', () => {
    const other = rleEncode(new Uint8Array(4).fill(1), 2, 2);
    expect(maskPixels([other], W, H).every((v) => v === 0)).toBe(true);
  });

  it('has no picture when no object has a mask', () => {
    expect(maskImageUrl([undefined, undefined], W, H)).toBeNull();
    expect(maskImageUrl([], W, H)).toBeNull();
  });
});
