import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ExportInfo, ForgeResult, Shape, WorkBridge, WorkMethod } from '../../shared/ipc';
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
 * BUG-02 hardening (BT-04.04): answers that come back after the picture changed must not land on the wrong
 * picture, Auto Label must not be undone by edits still waiting to be saved, and a failed save is not retried
 * on its own. Sample data only.
 */
afterEach(() => {
  removeBridge();
});

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const PRO = licence({ state: 'active', usable: true, features: { 'forge.annotation.ai_assist': true } });
const MODEL: ExportInfo = {
  name: 'model-1-sample',
  task: 'detection',
  architecture: 'fasterrcnn_mobilenet_v3_large_fpn',
  classes: ['ชิ้นงาน'],
  created_at: null,
};
const SAVED = 'บันทึกแล้ว';
const FAILED = /บันทึกไม่สำเร็จ/;

/**
 * Wraps the fake host: `holdNext(method, imageId)` keeps the next matching request waiting until release();
 * `rejectPolygons` answers saves like the real host does for a polygon in a Detection Project (BUG-01).
 */
function control(work: ReturnType<typeof workBridge>) {
  const real = work.call;
  const waiting: (() => void)[] = [];
  const ctl = {
    rejectPolygons: false,
    hold: null as { method: WorkMethod; imageId?: number } | null,
    held: () => waiting.length,
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
  };
  work.call = (async (method: WorkMethod, params: unknown): Promise<ForgeResult<unknown>> => {
    const imageId = (params as { image_id?: number } | undefined)?.image_id;
    if (ctl.hold && ctl.hold.method === method && ctl.hold.imageId === imageId) {
      ctl.hold = null;
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }
    if (method === 'annotation.saveShapes' && ctl.rejectPolygons) {
      const shapes = (params as { shapes: Shape[] }).shapes;
      if (shapes.some((s) => s.kind !== 'box')) {
        work.state.calls.push({ method, params });
        return { ok: false, error: { code: 'RPC--32602', message: 'detection projects use boxes only' } };
      }
    }
    return real(method, params as never);
  }) as unknown as WorkBridge['call'];
  return ctl;
}

function setup(task: 'detection' | 'instance-segmentation', readOnly = false, pending = false) {
  const work = workBridge(
    fakeWork({
      classes: [{ id: 1, name: 'ชิ้นงาน', color: '#39E6B0' }],
      images: [
        { id: 1, width: 200, height: 100, class_id: null, shapes: 0 },
        { id: 2, width: 200, height: 100, class_id: null, shapes: 0 },
      ],
      exports: [{ ...MODEL, task }],
      ...(pending
        ? { pending: [{ id: 99, image_id: 2, class_id: 1, kind: 'box', confidence: 0.9, origin: 'model' }] }
        : {}),
    }),
  );
  const ctl = control(work);
  installBridge(licenseBridge(PRO), undefined, projectBridge(), work);
  const project = openProject({ task, read_only: readOnly });
  const view = render(<AnnotationView project={project} license={PRO} />);
  return { work, ctl, view, project };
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

async function drawPolygon(svg: Element): Promise<void> {
  await userEvent.click(screen.getByTestId('tool-polygon'));
  for (const [x, y] of [
    [10, 10],
    [60, 10],
    [30, 50],
  ] as const)
    fireEvent.pointerDown(svg, { clientX: x, clientY: y, button: 0, pointerId: 1 });
  fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Enter' });
  await userEvent.click(screen.getByTestId('tool-box'));
}

const saveStatus = () => screen.getByTestId('shape-save-status');
const calls = (work: ReturnType<typeof workBridge>, method: WorkMethod, imageId?: number) =>
  work.state.calls.filter(
    (c) =>
      c.method === method &&
      (imageId === undefined || (c.params as { image_id?: number }).image_id === imageId),
  );

async function goTo(picture: number, key: 'ArrowRight' | 'ArrowLeft', count: number): Promise<Element> {
  fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key });
  await waitFor(() => {
    expect(screen.getByText(new RegExp(`รูปที่ ${String(picture)} จาก`))).toBeInTheDocument();
    expect(screen.getByTestId('shape-count')).toHaveTextContent(`${String(count)} รายการในรูปนี้`);
  });
  return surface();
}

// Several tests wait out the 700 ms auto save on purpose; on a busy machine they need more than the 5 s default.
describe('BUG-02 hardening', { timeout: 15_000 }, () => {
  it('a Smart Select cut that comes back after changing picture is dropped, not put on the new picture', async () => {
    const { work, ctl } = setup('instance-segmentation');
    await userEvent.click(await screen.findByTestId('tool-smart'));
    const svg = await surface();
    ctl.hold = { method: 'annotation.segmentAssist', imageId: 1 };
    drawBox(svg, 20, 20, 100, 80);
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    // the person moves on before the host answers
    await goTo(2, 'ArrowRight', 0);
    ctl.release();
    await new Promise((r) => setTimeout(r, 1200)); // longer than the 700 ms auto save delay
    expect(screen.getByTestId('shape-count')).toHaveTextContent('0 รายการในรูปนี้');
    expect(calls(work, 'annotation.saveShapes', 2)).toHaveLength(0);
    expect(calls(work, 'annotation.saveShapes', 1)).toHaveLength(0);
    expect(saveStatus()).toHaveTextContent(SAVED);
    // the person is told why nothing appeared
    expect(screen.getByTestId('shape-dropped')).toBeInTheDocument();
  });

  it('a Smart Select cut that comes back after another edit on the same picture does not drop that edit', async () => {
    const { work, ctl } = setup('instance-segmentation');
    await userEvent.click(await screen.findByTestId('tool-smart'));
    const svg = await surface();
    ctl.hold = { method: 'annotation.segmentAssist', imageId: 1 };
    drawBox(svg, 20, 20, 100, 80);
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    await drawPolygon(svg);
    expect(screen.getByTestId('shape-count')).toHaveTextContent('1 รายการในรูปนี้');
    ctl.release();
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(SAVED);
    });
    expect(work.state.shapes?.get(1)).toEqual([expect.objectContaining({ kind: 'polygon' })]);
  });

  it('copy from the previous picture that comes back after changing picture is dropped', async () => {
    const { work, ctl } = setup('detection');
    let svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(SAVED);
    });
    svg = await goTo(2, 'ArrowRight', 0);
    ctl.hold = { method: 'annotation.shapes', imageId: 1 };
    fireEvent.click(screen.getByTestId('copy-previous'));
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    await goTo(1, 'ArrowLeft', 1);
    ctl.release();
    await new Promise((r) => setTimeout(r, 1200));
    // picture 1 keeps its own one box; nothing was pasted into picture 2 behind the person's back
    expect(screen.getByTestId('shape-count')).toHaveTextContent('1 รายการในรูปนี้');
    expect(calls(work, 'annotation.saveShapes', 2)).toHaveLength(0);
    expect(work.state.shapes?.get(1)).toHaveLength(1);
    expect(svg).toBeInTheDocument();
    expect(screen.getByTestId('shape-dropped')).toBeInTheDocument();
  });

  it('Auto Label saves waiting edits first, then starts', async () => {
    const { work } = setup('detection');
    const svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    // start before the 700 ms auto save: the box must reach the host before the job reads the pictures
    fireEvent.click(screen.getByTestId('autolabel-start'));
    await waitFor(() => {
      expect(calls(work, 'annotation.autoLabel')).toHaveLength(1);
    });
    const order = work.state.calls.map((c) => c.method);
    expect(order.indexOf('annotation.saveShapes')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('annotation.saveShapes')).toBeLessThan(order.indexOf('annotation.autoLabel'));
    expect(work.state.shapes?.get(1)).toEqual([
      expect.objectContaining({ kind: 'box', box: [10, 10, 30, 30] }),
    ]);
  });

  it('Auto Label does not start while an edit cannot be saved, and starts once it can', async () => {
    const { work, ctl } = setup('detection');
    ctl.rejectPolygons = true;
    const svg = await surface();
    await drawPolygon(svg);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(FAILED);
    });
    fireEvent.click(screen.getByTestId('autolabel-start'));
    expect(await screen.findByTestId('autolabel-unsaved')).toBeInTheDocument();
    expect(calls(work, 'annotation.autoLabel')).toHaveLength(0);
    // the editor still has the edit and still says why
    expect(screen.getAllByTestId('shape-polygon')).toHaveLength(1);
    expect(saveStatus()).toHaveTextContent(FAILED);
    // once the edit can be saved, Auto Label starts and the warning goes
    await userEvent.click(screen.getByTestId('tool-select'));
    fireEvent.pointerDown(svg, { clientX: 30, clientY: 20, button: 0, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 30, clientY: 20, pointerId: 1 });
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Delete' });
    fireEvent.click(screen.getByTestId('autolabel-start'));
    await waitFor(() => {
      expect(calls(work, 'annotation.autoLabel')).toHaveLength(1);
    });
    expect(screen.queryByTestId('autolabel-unsaved')).not.toBeInTheDocument();
  });

  it('a failed save is not retried on its own (no retry loop)', async () => {
    const { work, ctl } = setup('detection');
    ctl.rejectPolygons = true;
    const svg = await surface();
    await drawPolygon(svg);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(FAILED);
    });
    const tries = calls(work, 'annotation.saveShapes', 1).length;
    await new Promise((r) => setTimeout(r, 2500)); // more than three auto save delays
    expect(calls(work, 'annotation.saveShapes', 1)).toHaveLength(tries);
    expect(saveStatus()).toHaveTextContent(FAILED);
  });

  it('a Project that becomes read-only keeps the unsaved edits and their warning, and allows no new edit', async () => {
    const { work, ctl, view, project } = setup('detection');
    ctl.rejectPolygons = true;
    const svg = await surface();
    await drawPolygon(svg);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(FAILED);
    });
    view.rerender(<AnnotationView project={{ ...project, read_only: true }} license={PRO} />);
    expect(screen.getAllByTestId('shape-polygon')).toHaveLength(1);
    expect(saveStatus()).toHaveTextContent(FAILED);
    expect(screen.queryByTestId('shape-save-retry')).not.toBeInTheDocument();
    const before = work.state.calls.length;
    drawBox(await surface(), 100, 10, 150, 60);
    await new Promise((r) => setTimeout(r, 1000));
    expect(screen.queryAllByTestId('shape-box')).toHaveLength(0);
    expect(work.state.calls.slice(before).filter((c) => c.method === 'annotation.saveShapes')).toHaveLength(
      0,
    );
  });

  it('a Smart Select cut that comes back after an undo does not bring the undone shape back', async () => {
    const { work, ctl } = setup('instance-segmentation');
    let svg = await surface();
    await drawPolygon(svg);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(SAVED);
    });
    await userEvent.click(screen.getByTestId('tool-smart'));
    svg = await surface();
    ctl.hold = { method: 'annotation.segmentAssist', imageId: 1 };
    drawBox(svg, 100, 20, 180, 80);
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByTestId('shape-count')).toHaveTextContent('0 รายการในรูปนี้');
    });
    ctl.release();
    await new Promise((r) => setTimeout(r, 1200));
    expect(screen.getByTestId('shape-count')).toHaveTextContent('0 รายการในรูปนี้');
    expect(screen.getByTestId('shape-dropped')).toBeInTheDocument();
    expect(work.state.shapes?.get(1)).toEqual([]);
    expect(saveStatus()).toHaveTextContent(SAVED);
  });

  it('a picture reload that comes back after a new edit does not wipe that edit from the screen', async () => {
    const { work, ctl } = setup('detection');
    const svg = await surface();
    // nothing to undo here yet, so undo asks the host and then reloads the picture: hold that reload
    ctl.hold = { method: 'annotation.shapes', imageId: 1 };
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    drawBox(svg, 10, 10, 40, 40);
    ctl.release();
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(SAVED);
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByTestId('shape-count')).toHaveTextContent('1 รายการในรูปนี้');
    expect(work.state.shapes?.get(1)).toEqual([expect.objectContaining({ kind: 'box' })]);
  });

  it('the picture cannot be edited while Auto Label writes, and one double click starts one job', async () => {
    const { work, ctl } = setup('detection');
    let svg = await surface();
    ctl.hold = { method: 'annotation.autoLabel' };
    fireEvent.click(screen.getByTestId('autolabel-start'));
    fireEvent.click(screen.getByTestId('autolabel-start'));
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    expect(screen.getByTestId('shape-locked')).toBeInTheDocument();
    const before = calls(work, 'annotation.saveShapes').length;
    drawBox(svg, 10, 10, 40, 40);
    await new Promise((r) => setTimeout(r, 1000));
    expect(screen.queryAllByTestId('shape-box')).toHaveLength(0);
    expect(calls(work, 'annotation.saveShapes')).toHaveLength(before);
    ctl.release();
    await waitFor(() => {
      expect(screen.queryByTestId('shape-locked')).not.toBeInTheDocument();
    });
    expect(calls(work, 'annotation.autoLabel')).toHaveLength(1);
    // editing comes back when the job is done
    svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(work.state.shapes?.get(1)).toHaveLength(1);
    });
  });

  it('accept all, reject all and clear wait for unsaved edits; the warning goes once they are saved', async () => {
    const { work, ctl } = setup('detection', false, true);
    ctl.rejectPolygons = true;
    const svg = await surface();
    await drawPolygon(svg);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(FAILED);
    });
    for (const id of ['autolabel-accept-all', 'autolabel-reject-all', 'autolabel-clear']) {
      fireEvent.click(await screen.findByTestId(id));
      await screen.findByTestId('autolabel-unsaved');
      await waitFor(() => {
        expect(screen.getByTestId(id)).not.toBeDisabled();
      });
    }
    expect(calls(work, 'annotation.review')).toHaveLength(0);
    expect(calls(work, 'annotation.clearSuggestions')).toHaveLength(0);
    // the edit is removed and auto save succeeds: the warning goes without another click
    await userEvent.click(screen.getByTestId('tool-select'));
    fireEvent.pointerDown(svg, { clientX: 30, clientY: 20, button: 0, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 30, clientY: 20, pointerId: 1 });
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Delete' });
    await waitFor(() => {
      expect(screen.queryByTestId('autolabel-unsaved')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('autolabel-accept-all'));
    await waitFor(() => {
      expect(calls(work, 'annotation.review')).toHaveLength(1);
    });
  });

  it('the editor shows "saved" when Auto Label saved its edits for it', async () => {
    const { work, ctl } = setup('detection');
    const svg = await surface();
    ctl.hold = { method: 'annotation.autoLabel' };
    drawBox(svg, 10, 10, 40, 40);
    fireEvent.click(screen.getByTestId('autolabel-start'));
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    expect(calls(work, 'annotation.saveShapes', 1)).toHaveLength(1);
    expect(saveStatus()).toHaveTextContent(SAVED);
    ctl.release();
    await waitFor(() => {
      expect(screen.queryByTestId('shape-locked')).not.toBeInTheDocument();
    });
  });

  it('a Smart Select cut that comes back after "clear suggestions" is dropped and does not bring them back', async () => {
    const { work, ctl } = setup('instance-segmentation', false, true);
    await userEvent.click(await screen.findByTestId('tool-smart'));
    const svg = await surface();
    ctl.hold = { method: 'annotation.segmentAssist', imageId: 1 };
    drawBox(svg, 20, 20, 100, 80);
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    fireEvent.click(screen.getByTestId('autolabel-clear'));
    await waitFor(() => {
      expect(calls(work, 'annotation.clearSuggestions')).toHaveLength(1);
    });
    ctl.release();
    await new Promise((r) => setTimeout(r, 1200)); // longer than the 700 ms auto save delay
    // the late cut was not saved over the cleared picture (a save replaces all its shapes)
    expect(calls(work, 'annotation.saveShapes')).toHaveLength(0);
    expect(screen.getByTestId('shape-count')).toHaveTextContent('0 รายการในรูปนี้');
  });

  it('two actions clicked in the same moment run one at a time: the second is ignored', async () => {
    const { work, ctl } = setup('detection', false, true);
    await surface();
    await screen.findByTestId('autolabel-accept-all');
    ctl.hold = { method: 'annotation.autoLabel' };
    act(() => {
      screen.getByTestId('autolabel-start').click();
      screen.getByTestId('autolabel-accept-all').click();
    });
    await waitFor(() => {
      expect(ctl.held()).toBe(1);
    });
    ctl.release();
    await waitFor(() => {
      expect(screen.queryByTestId('shape-locked')).not.toBeInTheDocument();
    });
    expect(calls(work, 'annotation.autoLabel')).toHaveLength(1);
    expect(calls(work, 'annotation.review')).toHaveLength(0);
  });

  it('a drag that the Auto Label lock interrupts is put back, not left unsaved on screen', async () => {
    const { work, ctl } = setup('detection');
    const svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(saveStatus()).toHaveTextContent(SAVED);
    });
    const saves = calls(work, 'annotation.saveShapes').length;
    await userEvent.click(screen.getByTestId('tool-select'));
    fireEvent.pointerDown(svg, { clientX: 25, clientY: 25, button: 0, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 85, clientY: 55, pointerId: 1 });
    expect(screen.getByTestId('shape-box')).toHaveAttribute('x', '70');
    ctl.hold = { method: 'annotation.autoLabel' };
    fireEvent.click(screen.getByTestId('autolabel-start'));
    await screen.findByTestId('shape-locked');
    fireEvent.pointerUp(svg, { clientX: 85, clientY: 55, pointerId: 1 });
    expect(screen.getByTestId('shape-box')).toHaveAttribute('x', '10');
    expect(screen.getByTestId('shape-dropped')).toBeInTheDocument();
    expect(calls(work, 'annotation.saveShapes')).toHaveLength(saves);
    ctl.release();
    await waitFor(() => {
      expect(screen.queryByTestId('shape-locked')).not.toBeInTheDocument();
    });
    expect(work.state.shapes?.get(1)).toEqual([expect.objectContaining({ box: [10, 10, 30, 30] })]);
  });
});
