import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoTestResult } from '../../shared/ipc';
import { rleEncode } from '../../renderer/src/annotate/geometry';
import { FramePlayer } from '../../renderer/src/views/ModelTests';

/**
 * Segmentation masks in the video test (overnight Task 5): the model's own masks of a tested frame are drawn over
 * it, each box in its mask's colour; detection frames keep plain boxes; a mask of another size is not drawn.
 * Sample data only.
 */
const W = 64;
const H = 48;
const JOB = '0f8e2c1a-1b2c-4d3e-8f90-123456789abc';

function mask(x0: number, y0: number, x1: number, y1: number, w = W, h = H) {
  const bits = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1 - (y - y0); x++) bits[y * w + x] = 1; // a slanted shape
  return rleEncode(bits, w, h);
}

beforeEach(() => {
  // jsdom has no 2D canvas: a stand-in that records what is put on it
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    putImageData: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
  if (typeof globalThis.ImageData === 'undefined')
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          public data: Uint8ClampedArray,
          public width: number,
          public height: number,
        ) {}
      },
    );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function result(objects: NonNullable<VideoTestResult['frames'][number]['objects']>): VideoTestResult {
  return {
    video: 'line.avi',
    fps: 10,
    total_frames: 10,
    threshold: 0.5,
    counts: { part: objects.length },
    frames: [{ frame: 0, time_s: 0, index: 0, objects }],
  };
}

async function showFrame(): Promise<void> {
  const img = (await screen.findByTestId('export-video-frames')).querySelector('img') as HTMLImageElement;
  Object.defineProperty(img, 'naturalWidth', { value: W });
  Object.defineProperty(img, 'naturalHeight', { value: H });
  fireEvent.load(img);
  await waitFor(() => {
    expect(document.querySelector('[data-mark]')).not.toBeNull();
  });
}

const strokes = () => [...document.querySelectorAll('[data-mark] rect')].map((r) => r.getAttribute('stroke'));

describe('Segmentation masks in the video test', () => {
  it("draws each object's own mask over the frame and colours its box to match", async () => {
    render(
      <FramePlayer
        jobId={JOB}
        result={result([
          { class: 'part', score: 0.9, box: [2, 2, 20, 20], mask: mask(2, 2, 22, 22) },
          { class: 'part', score: 0.8, box: [30, 10, 20, 20], mask: mask(30, 10, 50, 30) },
          { class: 'part', score: 0.6, box: [5, 30, 10, 10] }, // no mask from the model
        ])}
      />,
    );
    await showFrame();
    const image = screen.getByTestId('export-video-masks');
    expect(image).toHaveAttribute('data-masks', '2');
    expect(image).toHaveAttribute('href', 'data:image/png;base64,AAAA');
    // the mask picture covers the frame exactly (frame pixels)
    expect([image.getAttribute('width'), image.getAttribute('height')]).toEqual([String(W), String(H)]);
    expect(image.closest('svg')?.getAttribute('viewBox')).toBe(`0 0 ${String(W)} ${String(H)}`);
    expect(strokes()).toEqual(['rgb(34 211 238)', 'rgb(250 204 21)', 'var(--bt-color-accent, #22d3ee)']);
  });

  it('a detection frame (no masks) shows plain boxes and no mask picture', async () => {
    render(<FramePlayer jobId={JOB} result={result([{ class: 'part', score: 0.9, box: [2, 2, 20, 20] }])} />);
    await showFrame();
    expect(screen.queryByTestId('export-video-masks')).toBeNull();
    expect(strokes()).toEqual(['var(--bt-color-accent, #22d3ee)']);
  });

  it('a mask of another size than the frame is not drawn', async () => {
    render(
      <FramePlayer
        jobId={JOB}
        result={result([
          { class: 'part', score: 0.9, box: [2, 2, 20, 20], mask: mask(2, 2, 22, 22, W * 2, H * 2) },
          { class: 'part', score: 0.8, box: [30, 10, 20, 20], mask: mask(30, 10, 50, 30) },
        ])}
      />,
    );
    await showFrame();
    expect(screen.getByTestId('export-video-masks')).toHaveAttribute('data-masks', '1');
    expect(strokes()).toEqual(['var(--bt-color-accent, #22d3ee)', 'rgb(250 204 21)']);
  });
});
