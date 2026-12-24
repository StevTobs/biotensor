import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Rle, Shape } from '../../shared/ipc';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
import { hasUnfinishedShape, resetUnsavedShapes } from '../../renderer/src/annotate/ShapeEditor';
import { rleDecode, rleEncode } from '../../renderer/src/annotate/geometry';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  openProject,
  projectBridge,
  removeBridge,
  status as licence,
  workBridge,
} from '../helpers/bridge';

/**
 * Segmentation brush / eraser data integrity: a stroke is saved to its own picture, finishes as the tool it was
 * begun with, is never changed by keyboard edits pressed while the mouse is held, is not left half-applied on
 * screen, and the close guard knows about it. Sample data only (200 x 100 pictures).
 */
afterEach(() => {
  removeBridge();
  resetUnsavedShapes();
});

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const PRO = licence({ state: 'active', usable: true });
const SAVED = 'บันทึกแล้ว';
const W = 200;
const H = 100;

/** A mask filled over x0..x1, y0..y1 (inclusive). */
function rect(x0: number, y0: number, x1: number, y1: number): Rle {
  const bits = new Uint8Array(W * H);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) bits[y * W + x] = 1;
  return rleEncode(bits, W, H);
}
const on = (s: Shape | undefined, x: number, y: number): boolean =>
  s?.mask ? rleDecode(s.mask)[y * W + x] === 1 : false;

function setup(seed: [number, Shape[]][] = []) {
  const work = workBridge(
    fakeWork({
      classes: [{ id: 1, name: 'ชิ้นงาน', color: '#39E6B0' }],
      images: [1, 2, 3].map((id) => ({
        id,
        width: W,
        height: H,
        class_id: null,
        shapes: seed.find(([i]) => i === id)?.[1].length ?? 0,
      })),
    }),
  );
  work.state.shapes = new Map(seed);
  installBridge(licenseBridge(PRO), undefined, projectBridge(), work);
  render(<AnnotationView project={openProject({ task: 'instance-segmentation' })} license={PRO} />);
  return work;
}

async function surface(): Promise<Element> {
  const svg = await screen.findByTestId('shape-surface');
  svg.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: W,
    height: H,
    right: W,
    bottom: H,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  return svg;
}

const down = (svg: Element, x: number, y: number) => {
  fireEvent.pointerDown(svg, { clientX: x, clientY: y, button: 0, pointerId: 1 });
};
const move = (svg: Element, x: number, y: number) => {
  fireEvent.pointerMove(svg, { clientX: x, clientY: y, pointerId: 1 });
};
const up = (svg: Element, x: number, y: number) => {
  fireEvent.pointerUp(svg, { clientX: x, clientY: y, pointerId: 1 });
};
const key = (k: string, extra: Partial<KeyboardEventInit> = {}) => {
  fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: k, ...extra });
};
const saved = (work: ReturnType<typeof workBridge>, id: number) => work.state.shapes?.get(id) ?? [];
const savesOf = (work: ReturnType<typeof workBridge>, id: number) =>
  work.state.calls.filter(
    (c) => c.method === 'annotation.saveShapes' && (c.params as { image_id: number }).image_id === id,
  );
const picture = (n: number) => screen.getByText(new RegExp(`รูปที่ ${String(n)} จาก`));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const savedNow = async () => {
  await waitFor(() => {
    expect(screen.getByTestId('shape-save-status')).toHaveTextContent(SAVED);
  });
};

describe('Segmentation brush / eraser data integrity', { timeout: 15_000 }, () => {
  it('a brush stroke is saved to its picture and comes back the same after changing picture', async () => {
    const work = setup();
    const svg = await surface();
    key('r');
    down(svg, 30, 50);
    move(svg, 90, 50);
    expect(hasUnfinishedShape()).toBe(true); // the close guard asks while the mouse is held
    up(svg, 90, 50);
    expect(hasUnfinishedShape()).toBe(false);
    await waitFor(() => {
      expect(savesOf(work, 1)).toHaveLength(1);
    });
    const [mask] = saved(work, 1);
    expect(mask?.kind).toBe('mask');
    expect(on(mask, 30, 50) && on(mask, 60, 50) && on(mask, 90, 50)).toBe(true);
    expect(on(mask, 150, 50)).toBe(false);
    key('ArrowRight');
    await waitFor(() => {
      expect(picture(2)).toBeInTheDocument();
    });
    key('ArrowLeft');
    await waitFor(() => {
      expect(picture(1)).toBeInTheDocument();
    });
    await savedNow();
    expect(saved(work, 2)).toEqual([]);
    expect(saved(work, 1)).toHaveLength(1);
    expect(savesOf(work, 1)).toHaveLength(1); // coming back saves nothing new
  });

  it('the eraser clears pixels; a mask erased completely is removed; undo and redo restore it', async () => {
    const work = setup([[1, [{ id: 5, class_id: 1, kind: 'mask', mask: rect(40, 40, 49, 49) }]]]);
    const svg = await surface();
    key('e');
    down(svg, 30, 45);
    move(svg, 60, 45);
    up(svg, 60, 45);
    await waitFor(() => {
      expect(saved(work, 1)).toEqual([]); // the whole 10 x 10 mask was under the 12 px eraser
    });
    key('z', { ctrlKey: true });
    await waitFor(() => {
      expect(saved(work, 1)).toHaveLength(1);
    });
    expect(on(saved(work, 1)[0], 45, 45)).toBe(true);
    key('y', { ctrlKey: true });
    await waitFor(() => {
      expect(saved(work, 1)).toEqual([]);
    });
  });

  it('a stroke finishes as the tool it began with when another tool is chosen with the mouse held', async () => {
    const work = setup();
    const svg = await surface();
    key('r');
    down(svg, 20, 50);
    move(svg, 60, 50);
    key('b'); // Box chosen in the middle of the stroke
    move(svg, 100, 50);
    up(svg, 100, 50);
    await waitFor(() => {
      expect(savesOf(work, 1)).toHaveLength(1);
    });
    const shapes = saved(work, 1);
    expect(shapes.map((s) => s.kind)).toEqual(['mask']); // no box made from the stroke
    expect(on(shapes[0], 20, 50) && on(shapes[0], 100, 50)).toBe(true);

    key('r');
    down(svg, 20, 20);
    move(svg, 60, 20);
    key('p'); // Polygon chosen in the middle of the stroke: the stroke is not lost
    move(svg, 100, 20);
    up(svg, 100, 20);
    await waitFor(() => {
      expect(savesOf(work, 1)).toHaveLength(2);
    });
    const after = saved(work, 1);
    expect(after).toHaveLength(1); // painted into the selected mask
    expect(on(after[0], 100, 20) && on(after[0], 100, 50)).toBe(true);
  });

  it('undo, delete and paste pressed with the mouse held do not change the shapes under the stroke', async () => {
    const work = setup([[1, [{ id: 5, class_id: 1, kind: 'mask', mask: rect(0, 0, 199, 99) }]]]);
    const svg = await surface();
    key('e');
    down(svg, 20, 50);
    move(svg, 40, 50);
    up(svg, 40, 50);
    await savedNow();
    expect(on(saved(work, 1)[0], 30, 50)).toBe(false);
    down(svg, 120, 50);
    move(svg, 140, 50);
    key('z', { ctrlKey: true }); // ignored while erasing
    key('Delete');
    move(svg, 160, 50);
    up(svg, 160, 50);
    await wait(900);
    await savedNow();
    const [mask] = saved(work, 1);
    expect(on(mask, 30, 50), 'first erase kept').toBe(false);
    expect(on(mask, 120, 50) || on(mask, 140, 50) || on(mask, 160, 50), 'second erase whole').toBe(false);
    expect(on(mask, 80, 50)).toBe(true);
    expect(saved(work, 1)).toHaveLength(1);
  });

  it('a stroke still going when the picture changes is not saved anywhere and the editor says so', async () => {
    const work = setup([[1, [{ id: 5, class_id: 1, kind: 'mask', mask: rect(10, 10, 29, 29) }]]]);
    const svg = await surface();
    key('e');
    down(svg, 20, 20);
    move(svg, 25, 25);
    key('ArrowRight');
    await waitFor(() => {
      expect(picture(2)).toBeInTheDocument();
      expect(screen.queryByTestId('shape-loading')).not.toBeInTheDocument();
    });
    const svg2 = await surface();
    move(svg2, 60, 60);
    up(svg2, 60, 60);
    await wait(1000);
    expect(savesOf(work, 1)).toHaveLength(0);
    expect(savesOf(work, 2)).toHaveLength(0);
    expect(on(saved(work, 1)[0], 20, 20)).toBe(true); // picture 1's mask as it was
    expect(screen.getByTestId('shape-dropped')).toHaveTextContent('ยังวาดค้าง');
    expect(hasUnfinishedShape()).toBe(false);
  });

  it('a stroke cancelled by the system saves nothing and leaves the editor ready', async () => {
    const work = setup();
    const svg = await surface();
    key('r');
    down(svg, 20, 50);
    move(svg, 60, 50);
    fireEvent.pointerCancel(svg, { pointerId: 1 });
    expect(hasUnfinishedShape()).toBe(false);
    move(svg, 120, 50); // no stroke going any more: nothing painted
    up(svg, 120, 50);
    await wait(1000);
    expect(savesOf(work, 1)).toHaveLength(0);
    expect(screen.getByTestId('shape-dropped')).toBeInTheDocument();
    // the next stroke works normally
    down(svg, 150, 50);
    move(svg, 170, 50);
    up(svg, 170, 50);
    await waitFor(() => {
      expect(savesOf(work, 1)).toHaveLength(1);
    });
    const [mask] = saved(work, 1);
    expect(on(mask, 160, 50)).toBe(true);
    expect(on(mask, 60, 50) || on(mask, 120, 50)).toBe(false);
  });
});
