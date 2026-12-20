import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ForgeResult, Shape, WorkBridge, WorkMethod } from '../../shared/ipc';
import { resetUnsavedShapes } from '../../renderer/src/annotate/ShapeEditor';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
import { fakeWork, installBridge, openProject, removeBridge, workBridge } from '../helpers/bridge';

/**
 * BUG-02 regression (BT-04.04 / BT-04.01.10): the shape editor must say "บันทึกแล้ว" only after the engine host
 * confirmed every edit, and must keep edits whose save failed. Sample data only.
 */
afterEach(() => {
  removeBridge();
});

beforeAll(() => {
  // every wait below spans at least one 700 ms auto save delay
  configure({ asyncUtilTimeout: 4000 });
  // jsdom has no canvas: the mask layer is drawn only when a context exists.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const SAVED = 'บันทึกแล้ว';
const SAVING = 'กำลังบันทึก…';
const FAILED = /บันทึกไม่สำเร็จ/;

/**
 * Controls the fake host's `annotation.saveShapes`: `hold` keeps requests waiting until release(), and
 * `rejectPolygons` answers like the real host does for a polygon in a Detection Project (BUG-01, RPC -32602).
 */
function controlSaves(work: ReturnType<typeof workBridge>) {
  const real = work.call;
  const waiting: (() => void)[] = [];
  const ctl = {
    hold: false,
    rejectPolygons: false,
    held: () => waiting.length,
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
  };
  work.call = (async (method: WorkMethod, params: unknown): Promise<ForgeResult<unknown>> => {
    if (method === 'annotation.saveShapes') {
      if (ctl.hold)
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
      const shapes = (params as { shapes: Shape[] }).shapes;
      if (ctl.rejectPolygons && shapes.some((s) => s.kind !== 'box')) {
        work.state.calls.push({ method, params });
        return { ok: false, error: { code: 'RPC--32602', message: 'detection projects use boxes only' } };
      }
    }
    return real(method, params as never);
  }) as unknown as WorkBridge['call'];
  return ctl;
}

function setup(task: 'detection' | 'instance-segmentation' = 'detection') {
  const work = workBridge(
    fakeWork({
      classes: [{ id: 1, name: 'ชิ้นงาน', color: '#39E6B0' }],
      images: [
        { id: 1, width: 200, height: 100, class_id: null, shapes: 0 },
        { id: 2, width: 200, height: 100, class_id: null, shapes: 0 },
      ],
    }),
  );
  const ctl = controlSaves(work);
  installBridge(undefined, undefined, undefined, work);
  const view = render(<AnnotationView project={openProject({ task })} />);
  return { work, ctl, view };
}

/** jsdom has no layout: give the drawing surface the picture's size so clicks map 1:1 to pixels. */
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

async function drawPolygon(svg: Element, points: [number, number][]): Promise<void> {
  await userEvent.click(screen.getByTestId('tool-polygon'));
  for (const [x, y] of points)
    fireEvent.pointerDown(svg, { clientX: x, clientY: y, button: 0, pointerId: 1 });
  fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Enter' });
  await userEvent.click(screen.getByTestId('tool-box'));
}

const status = () => screen.getByTestId('shape-save-status');
const saves = (work: ReturnType<typeof workBridge>, imageId: number) =>
  work.state.calls.filter(
    (c) => c.method === 'annotation.saveShapes' && (c.params as { image_id: number }).image_id === imageId,
  );

/** Changes picture and waits until that picture's `count` shapes are on screen (editing is possible then). */
async function goTo(picture: number, key: 'ArrowRight' | 'ArrowLeft', count: number): Promise<Element> {
  fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key });
  await waitFor(() => {
    expect(screen.getByText(new RegExp(`รูปที่ ${String(picture)} จาก`))).toBeInTheDocument();
    expect(screen.getByTestId('shape-count')).toHaveTextContent(`${String(count)} รายการในรูปนี้`);
  });
  await waitFor(() => {
    expect(status()).not.toHaveTextContent(SAVING);
  });
  return surface();
}

const CLASS_GONE = { code: 'BT-ENG-2103', message: 'class not found' };
const CLASS_GONE_TEXT = /ไม่พบ Class นี้/;

describe('BUG-02 annotation auto save', () => {
  it('rapid consecutive edits: every box is saved, and "saved" shows only after the host confirmed', async () => {
    const { work, ctl } = setup();
    const svg = await surface();
    ctl.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    drawBox(svg, 50, 10, 80, 40);
    drawBox(svg, 90, 10, 120, 40);
    expect(screen.getAllByTestId('shape-box')).toHaveLength(3);
    expect(status()).toHaveTextContent('ยังไม่บันทึก');
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    // the request is with the host: never "saved" before its answer
    expect(status()).toHaveTextContent(SAVING);
    expect(work.state.shapes?.get(1)).toBeUndefined();
    ctl.hold = false;
    ctl.release();
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([
      [10, 10, 30, 30],
      [50, 10, 30, 30],
      [90, 10, 30, 30],
    ]);
  }, 15_000);

  it('an edit made while a save is in flight is not reported as saved when the earlier save returns', async () => {
    const { work, ctl } = setup();
    const svg = await surface();
    ctl.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    drawBox(svg, 50, 10, 80, 40);
    // let the second auto save fire while the first request is still waiting
    await new Promise((r) => setTimeout(r, 900));
    ctl.release(); // only the first answer comes back
    await waitFor(() => {
      expect(work.state.shapes?.get(1)).toHaveLength(1);
    });
    expect(status()).not.toHaveTextContent(SAVED);
    await waitFor(() => {
      expect(ctl.held()).toBe(1); // the second save is sent after the first, not alongside it
    });
    ctl.hold = false;
    ctl.release();
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    expect(work.state.shapes?.get(1)).toHaveLength(2);
  }, 15_000);

  it('save failure: shows the error, keeps the edits on screen and saves them when the user retries', async () => {
    const { work } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(status()).toHaveTextContent(FAILED);
    });
    expect(screen.getByText(CLASS_GONE_TEXT)).toBeInTheDocument();
    expect(screen.getAllByTestId('shape-box')).toHaveLength(1);
    expect(work.state.shapes?.get(1)).toBeUndefined();
    delete work.state.fail['annotation.saveShapes'];
    await userEvent.click(screen.getByTestId('shape-save-retry'));
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    expect(work.state.shapes?.get(1)).toEqual([
      expect.objectContaining({ kind: 'box', box: [10, 10, 30, 30] }),
    ]);
    expect(screen.queryByText(CLASS_GONE_TEXT)).toBeNull();
    expect(screen.queryByTestId('shape-save-retry')).toBeNull();
  }, 15_000);

  it('BUG-02 as reproduced: after a rejected polygon, box B survives changing picture and is saved once fixable', async () => {
    const { work, ctl } = setup('detection');
    ctl.rejectPolygons = true;
    let svg = await surface();
    drawBox(svg, 10, 10, 50, 50); // box A
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    await drawPolygon(svg, [
      [120, 20],
      [180, 20],
      [150, 80],
    ]);
    await waitFor(() => {
      expect(status()).toHaveTextContent(FAILED);
    });
    drawBox(svg, 10, 60, 40, 95); // box B
    await waitFor(() => {
      expect(saves(work, 1).length).toBeGreaterThanOrEqual(3);
    });
    expect(status()).toHaveTextContent(FAILED);

    // next picture: the unsaved edits of picture 1 are still reported, never "saved"
    await goTo(2, 'ArrowRight', 0);
    expect(status()).toHaveTextContent(FAILED);
    expect(status()).toHaveTextContent('1 รูป');
    // and back: both boxes and the polygon are still there (in the old code only box A came back)
    svg = await goTo(1, 'ArrowLeft', 3);
    expect(screen.getAllByTestId('shape-box')).toHaveLength(2);
    expect(screen.getAllByTestId('shape-polygon')).toHaveLength(1);
    expect(work.state.shapes?.get(1)).toHaveLength(1); // the host still has only box A

    // remove the polygon the host refuses: both boxes are saved
    await userEvent.click(screen.getByTestId('tool-select'));
    fireEvent.pointerDown(svg, { clientX: 150, clientY: 40, button: 0, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 150, clientY: 40, pointerId: 1 });
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Delete' });
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([
      [10, 10, 40, 40],
      [10, 60, 30, 35],
    ]);
  }, 20_000);

  it('navigation during a pending save: changing picture before the auto save delay saves the edit first', async () => {
    const { work, ctl } = setup();
    const svg = await surface();
    ctl.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'ArrowRight' }); // at once, no 700 ms wait
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    ctl.hold = false;
    ctl.release();
    await waitFor(() => {
      expect(screen.getByText(/รูปที่ 2 จาก/)).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    expect(work.state.shapes?.get(1)).toEqual([expect.objectContaining({ box: [10, 10, 30, 30] })]);
    await goTo(1, 'ArrowLeft', 1);
    expect(screen.getAllByTestId('shape-box')).toHaveLength(1);
  }, 15_000);

  it('multiple annotations on several pictures: a picture that keeps failing does not block saving another', async () => {
    const { work, ctl } = setup('detection');
    ctl.rejectPolygons = true;
    let svg = await surface();
    drawBox(svg, 10, 10, 50, 50);
    await drawPolygon(svg, [
      [120, 20],
      [180, 20],
      [150, 80],
    ]);
    await waitFor(() => {
      expect(status()).toHaveTextContent(FAILED);
    });
    svg = await goTo(2, 'ArrowRight', 0);
    drawBox(svg, 20, 20, 60, 60);
    drawBox(svg, 100, 20, 140, 60);
    await waitFor(() => {
      expect(work.state.shapes?.get(2)).toHaveLength(2);
    });
    expect(status()).toHaveTextContent(FAILED); // picture 1 is still not saved, and the status says so
    expect(status()).toHaveTextContent('1 รูป');
    expect(work.state.shapes?.get(1)).toBeUndefined();
  }, 15_000);

  it('application restart: what the host confirmed comes back; a failed save was never shown as saved', async () => {
    const first = setup();
    let svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    drawBox(svg, 50, 10, 80, 40);
    await waitFor(() => {
      expect(status()).toHaveTextContent(SAVED);
    });
    first.work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 90, 10, 120, 40);
    await waitFor(() => {
      expect(status()).toHaveTextContent(FAILED);
    });
    // quit: the window goes and the memory with it; reopen on the same Project data
    // (the save stays refused, so the closing editor's last attempt cannot reach the Project either)
    first.view.unmount();
    resetUnsavedShapes();
    render(<AnnotationView project={openProject({ task: 'detection' })} />);
    svg = await surface();
    expect(svg).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByTestId('shape-box')).toHaveLength(2);
    });
    expect(status()).toHaveTextContent(SAVED);
  }, 15_000);

  it('leaving the page while a save is failing keeps the edits for when the editor comes back', async () => {
    const first = setup();
    const svg = await surface();
    first.work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(status()).toHaveTextContent(FAILED);
    });
    first.view.unmount(); // another page of the app; same session
    render(<AnnotationView project={openProject({ task: 'detection' })} />);
    await surface();
    await waitFor(() => {
      expect(screen.getAllByTestId('shape-box')).toHaveLength(1);
    });
    expect(status()).toHaveTextContent(FAILED);
    delete first.work.state.fail['annotation.saveShapes'];
    await userEvent.click(screen.getByTestId('shape-save-retry'));
    await waitFor(() => {
      expect(first.work.state.shapes?.get(1)).toHaveLength(1);
    });
    expect(status()).toHaveTextContent(SAVED);
  }, 15_000);

  it('a save that keeps failing is never shown as saved, also after changing picture', async () => {
    const { work } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = { code: 'BT-ENG-2105', message: 'the image does not exist' };
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(screen.getByText('ไม่พบรูปภาพนี้ใน Dataset')).toBeInTheDocument();
    });
    expect(status()).toHaveTextContent(FAILED);
    await goTo(2, 'ArrowRight', 0);
    expect(saves(work, 1)).toHaveLength(2); // tried again when leaving the picture
    expect(status()).toHaveTextContent(FAILED);
    expect(status()).not.toHaveTextContent(SAVED);
  }, 15_000);
});
