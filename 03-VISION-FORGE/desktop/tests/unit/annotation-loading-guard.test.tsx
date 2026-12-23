import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ForgeResult, Shape, WorkBridge, WorkMethod } from '../../shared/ipc';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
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
 * B-13 (BT-04.04): while the next picture's shapes are loading the editor says so and takes no drawing; a drag
 * that was still going when the picture changed never lands on the new picture; drawing right after rapid
 * navigation goes to the picture on screen. Sample data only.
 */
afterEach(() => {
  removeBridge();
});

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const PRO = licence({ state: 'active', usable: true });
const SAVED = 'บันทึกแล้ว';
const BOX1: Shape = { id: 7, class_id: 1, kind: 'box', box: [10, 10, 30, 30] };
const BOX2: Shape = { id: 8, class_id: 1, kind: 'box', box: [120, 50, 20, 20] };

/** `hold` keeps the next annotation.shapes request for that picture waiting until release(). */
function control(work: ReturnType<typeof workBridge>) {
  const real = work.call;
  const waiting: (() => void)[] = [];
  const ctl = {
    hold: null as number | null,
    held: () => waiting.length,
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
  };
  work.call = (async (method: WorkMethod, params: unknown): Promise<ForgeResult<unknown>> => {
    const imageId = (params as { image_id?: number } | undefined)?.image_id;
    if (method === 'annotation.shapes' && ctl.hold === imageId) {
      ctl.hold = null;
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }
    return real(method, params as never);
  }) as unknown as WorkBridge['call'];
  return ctl;
}

function setup(seed: [number, Shape[]][] = []) {
  const work = workBridge(
    fakeWork({
      classes: [{ id: 1, name: 'ชิ้นงาน', color: '#39E6B0' }],
      images: [1, 2, 3, 4].map((id) => ({
        id,
        width: 200,
        height: 100,
        class_id: null,
        shapes: seed.find(([i]) => i === id)?.[1].length ?? 0,
      })),
    }),
  );
  work.state.shapes = new Map(seed);
  const ctl = control(work);
  installBridge(licenseBridge(PRO), undefined, projectBridge(), work);
  render(<AnnotationView project={openProject({ task: 'detection' })} license={PRO} />);
  return { work, ctl };
}

async function surface(): Promise<Element> {
  const svg = await screen.findByTestId('shape-surface');
  svg.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 200,
    height: 100,
    right: 200,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  return svg;
}

function drawBox(svg: Element, x1: number, y1: number, x2: number, y2: number): void {
  fireEvent.pointerDown(svg, { clientX: x1, clientY: y1, button: 0, pointerId: 1 });
  fireEvent.pointerMove(svg, { clientX: x2, clientY: y2, pointerId: 1 });
  fireEvent.pointerUp(svg, { clientX: x2, clientY: y2, pointerId: 1 });
}

const key = (k: string) => {
  fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: k });
};
const picture = (n: number) => screen.getByText(new RegExp(`รูปที่ ${String(n)} จาก`));
const saves = (work: ReturnType<typeof workBridge>, imageId: number) =>
  work.state.calls.filter(
    (c) => c.method === 'annotation.saveShapes' && (c.params as { image_id: number }).image_id === imageId,
  );
/** Shape boxes (filled), not the selection handles. */
const boxesOn = (svg: Element) => svg.querySelectorAll('rect[fill$="22"]').length;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('B-13 input guard while a picture loads', { timeout: 15_000 }, () => {
  it('says the picture is loading, shows no shapes of the previous picture and takes no drawing', async () => {
    const { work, ctl } = setup([[1, [BOX1]]]);
    const svg = await surface();
    expect(boxesOn(svg)).toBe(1);
    expect(screen.queryByTestId('shape-loading')).not.toBeInTheDocument();

    ctl.hold = 2;
    key('ArrowRight');
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    expect(picture(2)).toBeInTheDocument();
    const loading = screen.getByTestId('shape-loading');
    expect(loading).toHaveTextContent('กำลังโหลด');
    expect(screen.getByTestId('shape-viewport')).toHaveAttribute('aria-busy', 'true');
    expect(boxesOn(svg)).toBe(0); // picture 1's box is not drawn over picture 2

    drawBox(svg, 20, 20, 80, 80);
    expect(boxesOn(svg)).toBe(0); // no draft either: nothing looks accepted

    ctl.release();
    await waitFor(() => {
      expect(screen.queryByTestId('shape-loading')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('shape-viewport')).toHaveAttribute('aria-busy', 'false');
    await wait(1000); // longer than the 700 ms auto save
    expect(saves(work, 1)).toHaveLength(0);
    expect(saves(work, 2)).toHaveLength(0);
    expect(work.state.shapes?.get(1)).toEqual([BOX1]);

    // input is back once the picture is ready
    drawBox(await surface(), 20, 20, 80, 80);
    await waitFor(() => {
      expect(saves(work, 2)).toHaveLength(1);
    });
    expect(work.state.shapes?.get(2)).toEqual([expect.objectContaining({ box: [20, 20, 60, 60] })]);
    expect(work.state.shapes?.get(1)).toEqual([BOX1]);
  });

  it('a box still being dragged when the picture changes is not put on the next picture', async () => {
    const { work } = setup();
    const svg = await surface();
    fireEvent.pointerDown(svg, { clientX: 20, clientY: 20, button: 0, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 60, clientY: 60, pointerId: 1 });
    key('ArrowRight');
    await waitFor(() => {
      expect(picture(2)).toBeInTheDocument();
      expect(screen.queryByTestId('shape-loading')).not.toBeInTheDocument();
    });
    const svg2 = await surface();
    fireEvent.pointerMove(svg2, { clientX: 90, clientY: 90, pointerId: 1 });
    fireEvent.pointerUp(svg2, { clientX: 90, clientY: 90, pointerId: 1 });
    await wait(1000);
    expect(boxesOn(svg2)).toBe(0);
    expect(saves(work, 2)).toHaveLength(0);
    expect(saves(work, 1)).toHaveLength(0);
  });

  it('a shape still being moved when the picture changes does not overwrite a shape of the next picture', async () => {
    const { work } = setup([
      [1, [BOX1]],
      [2, [BOX2]],
    ]);
    await userEvent.click(await screen.findByTestId('tool-select'));
    const svg = await surface();
    fireEvent.pointerDown(svg, { clientX: 20, clientY: 20, button: 0, pointerId: 1 }); // grabs BOX1
    fireEvent.pointerMove(svg, { clientX: 30, clientY: 25, pointerId: 1 });
    // ArrowRight would nudge the selected box: change picture with the Next button
    fireEvent.click(screen.getByRole('button', { name: /ถัดไป/ }));
    await waitFor(() => {
      expect(picture(2)).toBeInTheDocument();
      expect(screen.queryByTestId('shape-loading')).not.toBeInTheDocument();
    });
    const svg2 = await surface();
    fireEvent.pointerMove(svg2, { clientX: 60, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(svg2, { clientX: 60, clientY: 60, pointerId: 1 });
    await wait(1000);
    expect(saves(work, 2)).toHaveLength(0);
    expect(work.state.shapes?.get(2)).toEqual([BOX2]);
    expect(work.state.shapes?.get(1)).toEqual([BOX1]);
    const rect = svg2.querySelector('rect[fill$="22"]');
    expect(rect?.getAttribute('x')).toBe('120');
  });

  it('drawing right after rapid navigation goes to the picture on screen only', async () => {
    const { work } = setup();
    const svg = await surface();
    key('ArrowRight');
    drawBox(svg, 20, 20, 60, 60);
    key('ArrowRight');
    drawBox(svg, 20, 20, 60, 60);
    key('ArrowRight');
    drawBox(svg, 20, 20, 60, 60);
    await waitFor(() => {
      expect(picture(4)).toBeInTheDocument();
      expect(screen.queryByTestId('shape-loading')).not.toBeInTheDocument();
    });
    drawBox(await surface(), 30, 30, 70, 70);
    await waitFor(() => {
      expect(screen.getByTestId('shape-save-status')).toHaveTextContent(SAVED);
      expect(saves(work, 4)).toHaveLength(1);
    });
    await wait(1000);
    for (const id of [1, 2, 3]) expect(saves(work, id)).toHaveLength(0);
    expect(work.state.shapes?.get(4)).toEqual([expect.objectContaining({ box: [30, 30, 40, 40] })]);
  });
});
