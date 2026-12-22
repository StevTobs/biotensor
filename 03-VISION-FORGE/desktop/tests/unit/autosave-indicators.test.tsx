import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CloseAnswer, ForgeResult, WorkBridge, WorkMethod } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { CloseGuard } from '../../renderer/src/shell/CloseGuard';
import { StatusBar } from '../../renderer/src/shell/StatusBar';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
import { workErrorMessage } from '../../renderer/src/work/work';
import {
  ACTIVE_LITE,
  appInfo,
  fakeWork,
  installBridge,
  openProject,
  projectBridge,
  removeBridge,
  workBridge,
} from '../helpers/bridge';

/**
 * BUG-02 overnight round, confirmed defects only:
 * A. the status bar said "Auto Save · last …" while annotation saves failed,
 * B. a host JSON-RPC error showed its technical code (RPC--32602), a save that never reached the host said
 *    "Invalid request",
 * C. a shape still being drawn (polygon points placed, not closed) was dropped when the app closed.
 * Sample data only.
 */
afterEach(() => {
  removeBridge();
});

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const ctx: LicenseContextValue = {
  status: ACTIVE_LITE,
  engineError: null,
  loading: false,
  refresh: async () => null,
  apply: () => undefined,
};
const CLASS_GONE = { code: 'BT-ENG-2103', message: 'class not found' };
const RPC_INVALID = { code: 'RPC--32602', message: 'detection projects use boxes only' };

function setup(opts: { throwOnSave?: () => boolean } = {}) {
  const work = workBridge(
    fakeWork({
      classes: [{ id: 1, name: 'ชิ้นงาน', color: '#39E6B0' }],
      images: [
        { id: 1, width: 200, height: 100, class_id: null, shapes: 0 },
        { id: 2, width: 200, height: 100, class_id: null, shapes: 0 },
      ],
    }),
  );
  const waiting: (() => void)[] = [];
  const host = {
    hold: false,
    held: () => waiting.length,
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
  };
  const real = work.call;
  work.call = (async (method: WorkMethod, params: unknown): Promise<ForgeResult<unknown>> => {
    if (method === 'annotation.saveShapes') {
      // the IPC call itself fails (the request never reaches the host)
      if (opts.throwOnSave?.()) throw new Error('ipc channel closed');
      if (host.hold)
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
    }
    return real(method, params as never);
  }) as unknown as WorkBridge['call'];
  const open = openProject({ task: 'detection' });
  const project = projectBridge();
  project.current = vi.fn(async () => ({ ok: true as const, value: open }));
  const bridge = installBridge(undefined, undefined, project, work);
  let hear: (id: number) => void = () => undefined;
  bridge.app.onCloseRequest = vi.fn((h: (id: number) => void) => {
    hear = h;
    return () => undefined;
  });
  const answers: [number, CloseAnswer, number | undefined][] = [];
  bridge.app.answerClose = vi.fn((id: number, a: CloseAnswer, pictures?: number) => {
    answers.push([id, a, pictures]);
  });
  const view = render(
    <>
      <StatusBar info={appInfo} license={ctx} />
      <AnnotationView project={open} />
      <CloseGuard />
    </>,
  );
  const requestClose = (id: number): void => {
    act(() => {
      hear(id);
    });
  };
  const finals = (): [number, CloseAnswer][] =>
    answers.filter(([, a]) => a !== 'busy').map(([id, a]) => [id, a] as [number, CloseAnswer]);
  return { work, host, answers, finals, requestClose, view, open };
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

/** Places polygon points without closing the polygon: a shape still being drawn. */
async function startPolygon(svg: Element, points: [number, number][]): Promise<void> {
  await userEvent.click(screen.getByTestId('tool-polygon'));
  for (const [x, y] of points)
    fireEvent.pointerDown(svg, { clientX: x, clientY: y, button: 0, pointerId: 1 });
}

const bar = () => screen.getByTestId('status-saved');
const guardDialog = () => screen.getByTestId<HTMLDialogElement>('close-guard');
const DRAWING_TITLE = 'ยังวาดรูปร่างไม่เสร็จ ยังไม่ได้ปิดโปรแกรม';

describe('A. status bar never says saved while annotation edits are not in the Project', () => {
  it('a failed save shows "not saved" with the picture count, not "Auto Save · last"', async () => {
    const { work } = setup();
    const svg = await surface();
    expect(bar()).toHaveAttribute('data-state', 'saved');
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(bar()).toHaveAttribute('data-state', 'failed');
    });
    expect(bar()).toHaveTextContent('บันทึกไม่สำเร็จ · 1 รูปยังไม่ได้ลงไฟล์ Project');
    expect(bar()).not.toHaveTextContent('บันทึกอัตโนมัติ');
    expect(bar()).not.toHaveTextContent('ล่าสุด');
    expect(bar().querySelector('.shell__dot')).toHaveAttribute('data-state', 'error');
  }, 15_000);

  it('after a successful retry it goes back to "Auto Save" with the time of that save', async () => {
    const { work } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(bar()).toHaveAttribute('data-state', 'failed');
    });
    delete work.state.fail['annotation.saveShapes'];
    await userEvent.click(screen.getByTestId('shape-save-retry'));
    await waitFor(() => {
      expect(bar()).toHaveAttribute('data-state', 'saved');
    });
    expect(bar()).toHaveTextContent('บันทึกอัตโนมัติ · ล่าสุด');
    expect(work.state.shapes?.get(1)).toHaveLength(1);
  }, 15_000);

  it('edits waiting for the host or in flight are shown as not saved yet, never as saved', async () => {
    const { host } = setup();
    const svg = await surface();
    host.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    // before the auto save delay: waiting
    expect(bar()).toHaveAttribute('data-state', 'pending');
    expect(bar()).toHaveTextContent('รอบันทึก · 1 รูป');
    await waitFor(() => {
      expect(host.held()).toBe(1);
    });
    expect(bar()).toHaveTextContent('กำลังบันทึก · 1 รูป');
    expect(bar()).not.toHaveTextContent('บันทึกอัตโนมัติ');
    host.hold = false;
    host.release();
    await waitFor(() => {
      expect(bar()).toHaveAttribute('data-state', 'saved');
    });
  }, 15_000);

  it('an editor opened again after a failed save shows the failure, not a clean state', async () => {
    const { work, view, open } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(screen.getByTestId('shape-save-retry')).toBeInTheDocument();
    });
    // leave the page and come back (the editor is created again)
    view.rerender(
      <>
        <StatusBar info={appInfo} license={ctx} />
        <CloseGuard />
      </>,
    );
    view.rerender(
      <>
        <StatusBar info={appInfo} license={ctx} />
        <AnnotationView project={open} />
        <CloseGuard />
      </>,
    );
    await surface();
    await waitFor(() => {
      expect(screen.getByTestId('shape-save-status')).toHaveTextContent('บันทึกไม่สำเร็จ (1 รูป)');
    });
    expect(bar()).toHaveAttribute('data-state', 'failed');
  }, 15_000);
});

describe('B. errors in words, no technical RPC codes', () => {
  it('a host JSON-RPC refusal (RPC--32602) is shown without its code', async () => {
    const { work } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = RPC_INVALID;
    drawBox(svg, 10, 10, 40, 40);
    const alert = await screen.findByText('AI Engine ไม่รับข้อมูลนี้ เพราะข้อมูลไม่ถูกต้อง');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(document.body).not.toHaveTextContent('RPC');
    expect(document.body).not.toHaveTextContent('32602');
  }, 15_000);

  it('a save that never reached the host says so, not "Invalid request"', async () => {
    let broken = true;
    const { finals, requestClose } = setup({ throwOnSave: () => broken });
    const svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    expect(await screen.findByText('ส่งคำขอบันทึกไปยัง AI Engine ไม่ได้ ลองอีกครั้ง')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('คำขอไม่ถูกต้อง');
    // the close guard says the same
    requestClose(1);
    expect(await screen.findByTestId('close-guard-error')).toHaveTextContent(
      'ส่งคำขอบันทึกไปยัง AI Engine ไม่ได้ ลองอีกครั้ง',
    );
    expect(finals()).toEqual([]);
    broken = false;
    await userEvent.click(screen.getByTestId('close-guard-retry'));
    await waitFor(() => {
      expect(finals()).toEqual([[1, 'close']]);
    });
  }, 15_000);

  it('workErrorMessage: no RPC code in any JSON-RPC fallback; BIOTENSOR codes keep their messages', () => {
    for (const code of ['RPC--32602', 'RPC--32601', 'RPC--32603', 'RPC--32700']) {
      const text = workErrorMessage({ code, message: 'internal detail' });
      expect(text).not.toMatch(/RPC|32\d{3}|internal detail/);
      expect(text).toMatch(/AI Engine/);
    }
    expect(workErrorMessage(CLASS_GONE)).toMatch(/ไม่พบ Class นี้/);
  });
});

describe('C. a shape still being drawn is not dropped by closing the app', () => {
  it('only an unfinished polygon: the app stays open and asks; cancel keeps the points', async () => {
    const { answers, finals, requestClose } = setup();
    const svg = await surface();
    await startPolygon(svg, [
      [10, 10],
      [60, 10],
    ]);
    expect(screen.getByTestId('shape-draft')).toBeInTheDocument();
    requestClose(1);
    expect(answers[0]).toEqual([1, 'busy', 0]); // main keeps the window open
    expect(await screen.findByText(DRAWING_TITLE)).toBeInTheDocument();
    expect(guardDialog().open).toBe(true);
    expect(finals()).toEqual([]);
    await userEvent.click(screen.getByTestId('close-guard-cancel'));
    expect(finals()).toEqual([[1, 'cancel']]);
    // the points are still there: finish the polygon, then closing saves it and closes
    fireEvent.pointerDown(svg, { clientX: 60, clientY: 60, button: 0, pointerId: 1 });
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Enter' });
    expect(screen.getAllByTestId('shape-polygon')).toHaveLength(1);
    requestClose(2);
    await waitFor(() => {
      expect(finals()).toEqual([
        [1, 'cancel'],
        [2, 'close'],
      ]);
    });
  }, 15_000);

  it('exit without the unfinished shape needs the explicit second confirmation', async () => {
    const { finals, requestClose } = setup();
    const svg = await surface();
    await startPolygon(svg, [[10, 10]]);
    requestClose(3);
    await screen.findByText(DRAWING_TITLE);
    await userEvent.click(screen.getByTestId('close-guard-discard'));
    expect(screen.getByTestId('close-guard-confirm-drawing')).toHaveTextContent('รูปร่างที่ยังวาดไม่เสร็จจะหายถาวร');
    expect(finals()).toEqual([]);
    await userEvent.click(screen.getByTestId('close-guard-back'));
    expect(screen.getByText(DRAWING_TITLE)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('close-guard-discard'));
    await userEvent.click(screen.getByTestId('close-guard-discard-confirm'));
    expect(finals()).toEqual([[3, 'discard']]);
  }, 15_000);

  it('saved edits plus an unfinished shape: saves first, then asks instead of closing', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    drawBox(svg, 10, 10, 40, 40);
    await startPolygon(svg, [
      [100, 10],
      [150, 10],
    ]);
    requestClose(4);
    expect(await screen.findByText(DRAWING_TITLE)).toBeInTheDocument();
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([[10, 10, 30, 30]]);
    expect(finals()).toEqual([]);
    expect(bar()).toHaveAttribute('data-state', 'saved');
  }, 15_000);

  it('a failed save also mentions the unfinished shape', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await startPolygon(svg, [[100, 10]]);
    requestClose(5);
    expect(await screen.findByTestId('close-guard-also-drawing')).toBeInTheDocument();
    expect(finals()).toEqual([]);
  }, 15_000);

  it('a closed polygon is a shape, not a draft: no question, saved and closed', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    await startPolygon(svg, [
      [10, 10],
      [60, 10],
      [60, 60],
    ]);
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Enter' });
    requestClose(6);
    await waitFor(() => {
      expect(finals()).toEqual([[6, 'close']]);
    });
    expect(work.state.shapes?.get(1)).toEqual([expect.objectContaining({ kind: 'polygon' })]);
    expect(screen.queryByText(DRAWING_TITLE)).toBeNull();
  }, 15_000);

  it('Escape drops the drawing on purpose: closing then needs no question', async () => {
    const { finals, requestClose } = setup();
    const svg = await surface();
    await startPolygon(svg, [[10, 10]]);
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'Escape' });
    requestClose(7);
    expect(finals()).toEqual([[7, 'close']]);
  }, 15_000);
});
