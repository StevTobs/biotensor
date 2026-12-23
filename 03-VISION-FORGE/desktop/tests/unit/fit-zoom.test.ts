import { describe, expect, it } from 'vitest';
import { fitZoom } from '../../renderer/src/annotate/geometry';

/** B-12 "Fit": zoom = share of the viewport width the picture takes. */
describe('fitZoom', () => {
  const shown = (z: number, availW: number, w: number, h: number) => ({
    w: z * availW,
    h: (z * availW * h) / w,
  });

  it('a wide picture in a tall area fills the width', () => {
    expect(fitZoom(1000, 800, 1600, 600)).toBe(1);
  });

  it('a portrait picture is limited by the height and keeps its aspect ratio', () => {
    const z = fitZoom(1000, 600, 500, 1500);
    const s = shown(z, 1000, 500, 1500);
    expect(s.h).toBeLessThanOrEqual(600);
    expect(s.h).toBeGreaterThan(598);
    expect(s.w / s.h).toBeCloseTo(500 / 1500, 2);
  });

  it('a very large picture fits the same way as a small one of the same shape', () => {
    expect(fitZoom(1000, 500, 8000, 6000)).toBe(fitZoom(1000, 500, 800, 600));
    const s = shown(fitZoom(1000, 500, 8000, 6000), 1000, 8000, 6000);
    expect(s.h).toBeLessThanOrEqual(500);
  });

  it('stays within 10% to 100% and copes with nothing measured yet', () => {
    expect(fitZoom(1000, 20, 100, 10_000)).toBe(0.1);
    expect(fitZoom(0, 500, 100, 100)).toBe(1);
    expect(fitZoom(500, 0, 100, 100)).toBe(1);
    expect(fitZoom(500, 500, 0, 100)).toBe(1);
  });
});
