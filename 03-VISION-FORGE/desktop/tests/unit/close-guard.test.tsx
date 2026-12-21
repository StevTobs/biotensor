import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CloseAnswer, ForgeResult, OpenProjectInfo, WorkBridge, WorkMethod } from '../../shared/ipc';
import { CloseGuard } from '../../renderer/src/shell/CloseGuard';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
import {
  fakeWork,
  installBridge,
  openProject,
  projectBridge,
  removeBridge,
  workBridge,
} from '../helpers/bridge';

/**
 * BUG-02 P0 (BT-04.04): closing the app with annotation edits the host has not confirmed. The app may close
 * only after the host confirmed every edit, or after the user explicitly chose to exit without saving.
 * Sample data only.
 */
afterEach(() => {
  removeBridge();
});

beforeAll(() => {
  configure({ asyncUtilTimeout: 4000 });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const CLASS_GONE = { code: 'BT-ENG-2103', message: 'class not found' };
const FAILED_TITLE = 'บันทึกไม่สำเร็จ ยังไม่ได้ปิดโปรแกรม';
const SAVING_TITLE = 'กำลังบันทึกก่อนปิดโปรแกรม';
const LOOKUP_TITLE = 'ตรวจสอบ Project ไม่ได้ ยังไม่ได้ปิดโปรแกรม';

function setup(opts: { hostProject?: OpenProjectInfo | null } = {}) {
  const work = workBridge(
    fakeWork({
      classes: [{ id: 1, name: 'ชิ้นงาน', color: '#39E6B0' }],
      images: [
        { id: 1, width: 200, height: 100, class_id: null, shapes: 0 },
        { id: 2, width: 200, height: 100, class_id: null, shapes: 0 },
      ],
    }),
  );
  // Every save request, in order, and a switch that keeps requests waiting at the host.
  const log: string[] = [];
  const waiting: (() => void)[] = [];
  const host = {
    hold: false,
    held: () => waiting.length,
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
    saves: (imageId: number) => log.filter((e) => e === `save:${String(imageId)}`).length,
  };
  const real = work.call;
  work.call = (async (method: WorkMethod, params: unknown): Promise<ForgeResult<unknown>> => {
    if (method === 'annotation.saveShapes') {
      log.push(`save:${String((params as { image_id: number }).image_id)}`);
      if (host.hold)
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
      const res = await real(method, params as never);
      log.push(`saved:${String((params as { image_id: number }).image_id)}:${res.ok ? 'ok' : 'failed'}`);
      return res;
    }
    return real(method, params as never);
  }) as unknown as WorkBridge['call'];

  const open = openProject({ task: 'detection' });
  const project = projectBridge();
  const hostProject = opts.hostProject === undefined ? open : opts.hostProject;
  project.current = vi.fn(async () => ({ ok: true as const, value: hostProject }));
  const bridge = installBridge(undefined, undefined, project, work);
  let hear: (id: number) => void = () => undefined;
  bridge.app.onCloseRequest = vi.fn((h: (id: number) => void) => {
    hear = h;
    return () => undefined;
  });
  const answers: [number, CloseAnswer, number | undefined][] = [];
  bridge.app.answerClose = vi.fn((id: number, a: CloseAnswer, pictures?: number) => {
    answers.push([id, a, pictures]);
    log.push(`answer:${String(id)}:${a}`);
  });
  render(
    <>
      <AnnotationView project={open} />
      <CloseGuard />
    </>,
  );
  /** Main asks to close (window button, Alt+F4, menu Quit: all arrive as this one request). */
  const requestClose = (id: number): void => {
    act(() => {
      hear(id);
    });
  };
  const finals = (): [number, CloseAnswer][] =>
    answers.filter(([, a]) => a !== 'busy').map(([id, a]) => [id, a] as [number, CloseAnswer]);
  return { work, host, log, answers, finals, requestClose, project, open };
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

const guardDialog = () => screen.getByTestId<HTMLDialogElement>('close-guard');
const status = () => screen.getByTestId('shape-save-status');

describe('BUG-02 close guard (renderer)', () => {
  it('1. no pending edits: answers "close" at once, without a dialog or a save', async () => {
    const { host, answers, requestClose } = setup();
    await surface();
    requestClose(1);
    expect(answers).toEqual([[1, 'close', 0]]);
    expect(guardDialog().open).toBe(false);
    expect(host.saves(1)).toBe(0);
  });

  it('2. close during the auto save delay: saves at once and closes only after the host confirmed', async () => {
    const { work, host, log, finals, requestClose } = setup();
    const svg = await surface();
    drawBox(svg, 10, 10, 40, 40); // the 700 ms auto save delay has not passed yet
    requestClose(1);
    await waitFor(() => {
      expect(finals()).toEqual([[1, 'close']]);
    });
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([[10, 10, 30, 30]]);
    // "close" only after the host's confirmation
    expect(log.indexOf('saved:1:ok')).toBeLessThan(log.indexOf('answer:1:close'));
    // the editor's own delayed save does not send the same edit again
    await new Promise((r) => setTimeout(r, 900));
    expect(host.saves(1)).toBe(1);
  }, 15_000);

  it('3. close during an active save: waits for that save, does not send the edit twice', async () => {
    const { work, host, finals, requestClose } = setup();
    const svg = await surface();
    host.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(host.held()).toBe(1); // the auto save request is with the host
    });
    requestClose(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(finals()).toEqual([]); // not before the host answered
    expect(guardDialog().open).toBe(true);
    host.hold = false;
    host.release();
    await waitFor(() => {
      expect(finals()).toEqual([[1, 'close']]);
    });
    expect(host.saves(1)).toBe(1);
    expect(work.state.shapes?.get(1)).toHaveLength(1);
  }, 15_000);

  it('4. save succeeds before close: shows "saving" while the host works, then closes', async () => {
    const { work, host, answers, finals, requestClose } = setup();
    const svg = await surface();
    host.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    requestClose(7);
    expect(answers[0]).toEqual([7, 'busy', 1]); // main keeps the window open
    await waitFor(() => {
      expect(host.held()).toBe(1);
    });
    expect(guardDialog().open).toBe(true);
    expect(screen.getByText(SAVING_TITLE)).toBeInTheDocument();
    expect(work.state.shapes?.get(1)).toBeUndefined();
    expect(finals()).toEqual([]);
    host.hold = false;
    host.release();
    await waitFor(() => {
      expect(finals()).toEqual([[7, 'close']]);
    });
    // the dialog closes on React's next render after the answer
    await waitFor(() => {
      expect(guardDialog().open).toBe(false);
    });
  }, 15_000);

  it('5. save fails before close: the app stays open, edits are kept, the three choices are offered', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    requestClose(1);
    expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();
    expect(screen.getByText(/การแก้ไข 1 รูปยังไม่ได้ลงไฟล์ Project และยังอยู่ครบ/)).toBeInTheDocument();
    expect(screen.getByTestId('close-guard-error')).toHaveTextContent(/ไม่พบ Class นี้/);
    expect(screen.getByTestId('close-guard-retry')).toBeEnabled();
    expect(screen.getByTestId('close-guard-cancel')).toBeInTheDocument();
    expect(screen.getByTestId('close-guard-discard')).toBeInTheDocument();
    expect(finals()).toEqual([]); // neither "close" nor "discard"
    expect(screen.getAllByTestId('shape-box')).toHaveLength(1);
    expect(work.state.shapes?.get(1)).toBeUndefined();
  }, 15_000);

  it('6. retry succeeds: saves the kept edits, then closes', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    requestClose(1);
    await screen.findByText(FAILED_TITLE);
    delete work.state.fail['annotation.saveShapes'];
    await userEvent.click(screen.getByTestId('close-guard-retry'));
    await waitFor(() => {
      expect(finals()).toEqual([[1, 'close']]);
    });
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([[10, 10, 30, 30]]);
  }, 15_000);

  it('7. cancel close: back to the editor with every edit, and the next close asks again', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    drawBox(svg, 50, 10, 80, 40);
    requestClose(1);
    await screen.findByText(FAILED_TITLE);
    await userEvent.click(screen.getByTestId('close-guard-cancel'));
    expect(finals()).toEqual([[1, 'cancel']]);
    expect(guardDialog().open).toBe(false);
    expect(screen.getAllByTestId('shape-box')).toHaveLength(2);
    expect(status()).toHaveTextContent(/บันทึกไม่สำเร็จ/);
    // the edits are still waiting to be saved: the next close asks again
    requestClose(2);
    expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();
    expect(finals()).toEqual([[1, 'cancel']]);
  }, 15_000);

  it('8. exit without saving needs an explicit confirmation; Escape and "back" never close', async () => {
    const { work, finals, requestClose } = setup();
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    requestClose(1);
    await screen.findByText(FAILED_TITLE);
    await userEvent.click(screen.getByTestId('close-guard-discard'));
    expect(screen.getByText('ออกโดยไม่บันทึก?')).toBeInTheDocument();
    expect(screen.getByText(/การแก้ไข 1 รูปที่ยังไม่ได้บันทึกจะหายถาวร/)).toBeInTheDocument();
    expect(finals()).toEqual([]);
    // Escape on the confirmation goes back to the choices
    fireEvent(guardDialog(), new Event('cancel', { cancelable: true }));
    expect(screen.getByText(FAILED_TITLE)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('close-guard-discard'));
    await userEvent.click(screen.getByTestId('close-guard-back'));
    expect(screen.getByText(FAILED_TITLE)).toBeInTheDocument();
    expect(finals()).toEqual([]);
    await userEvent.click(screen.getByTestId('close-guard-discard'));
    await userEvent.click(screen.getByTestId('close-guard-discard-confirm'));
    expect(finals()).toEqual([[1, 'discard']]);
  }, 15_000);

  it('9. several pictures with pending edits: all are saved before the app closes', async () => {
    const { work, host, finals, requestClose } = setup();
    let svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByText(/รูปที่ 2 จาก/)).toBeInTheDocument();
      expect(screen.getByTestId('shape-count')).toHaveTextContent('0 รายการในรูปนี้');
    });
    svg = await surface();
    drawBox(svg, 50, 10, 80, 40);
    requestClose(1);
    await screen.findByText(FAILED_TITLE);
    expect(screen.getByText(/การแก้ไข 2 รูปยังไม่ได้ลงไฟล์ Project/)).toBeInTheDocument();
    delete work.state.fail['annotation.saveShapes'];
    const before = [host.saves(1), host.saves(2)];
    await userEvent.click(screen.getByTestId('close-guard-retry'));
    await waitFor(() => {
      expect(finals()).toEqual([[1, 'close']]);
    });
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([[10, 10, 30, 30]]);
    expect(work.state.shapes?.get(2)?.map((s) => s.box)).toEqual([[50, 10, 30, 30]]);
    // the retry sent each picture once
    expect([host.saves(1) - (before[0] ?? 0), host.saves(2) - (before[1] ?? 0)]).toEqual([1, 1]);
  }, 20_000);

  it('10. repeated close requests: one dialog, one save, one final answer for the newest request', async () => {
    const { host, answers, finals, requestClose } = setup();
    const svg = await surface();
    host.hold = true;
    drawBox(svg, 10, 10, 40, 40);
    requestClose(1);
    requestClose(2);
    requestClose(3);
    await waitFor(() => {
      expect(host.held()).toBe(1);
    });
    expect(screen.getAllByTestId('close-guard')).toHaveLength(1);
    expect(answers.map(([id, a]) => `${String(id)}:${a}`)).toEqual(['1:busy', '2:busy', '3:busy']);
    host.hold = false;
    host.release();
    await waitFor(() => {
      expect(finals()).toEqual([[3, 'close']]);
    });
    expect(host.saves(1)).toBe(1);
  }, 15_000);

  it('edits of a Project that is not open on the host are never sent to the open one', async () => {
    const other = openProject({ id: '7a3c2f4e-0000-4000-8000-000000000099', name: 'อีก Project (ตัวอย่าง)' });
    const { work, host, finals, requestClose } = setup({ hostProject: other });
    const svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    await waitFor(() => {
      expect(status()).toHaveTextContent(/บันทึกไม่สำเร็จ/);
    });
    delete work.state.fail['annotation.saveShapes'];
    const sent = host.saves(1);
    requestClose(1);
    await screen.findByText(FAILED_TITLE);
    expect(host.saves(1)).toBe(sent); // nothing sent by the close
    expect(screen.getByText(/1 รูปเป็นของ Project อื่นที่ไม่ได้เปิดอยู่/)).toBeInTheDocument();
    expect(screen.getByTestId('close-guard-retry')).toBeDisabled();
    expect(finals()).toEqual([]);
  }, 15_000);

  describe('project lookup failure (which Project is open cannot be checked)', () => {
    const REFUSED = { ok: false as const, error: { code: 'BT-ENG-0400', message: 'request refused' } };

    it('nothing is saved, edits are kept, Retry Save is not offered; "check again" is', async () => {
      const { project, host, finals, requestClose } = setup();
      const svg = await surface();
      project.current.mockImplementation(async () => REFUSED);
      drawBox(svg, 10, 10, 40, 40);
      requestClose(1);
      expect(await screen.findByText(LOOKUP_TITLE)).toBeInTheDocument();
      expect(screen.getByTestId('close-guard-lookup-error')).toHaveTextContent(/ไม่ให้การแก้ไขไปลง Project ผิด/);
      expect(screen.getByText(/การแก้ไข 1 รูปยังไม่ได้ลงไฟล์ Project และยังอยู่ครบ/)).toBeInTheDocument();
      expect(screen.queryByTestId('close-guard-retry')).toBeNull();
      expect(screen.getByTestId('close-guard-lookup-retry')).toBeEnabled();
      expect(host.saves(1)).toBe(0); // the close sent nothing without a confirmed Project
      expect(screen.getAllByTestId('shape-box')).toHaveLength(1);
      expect(finals()).toEqual([]);
    }, 15_000);

    it('a lookup that throws is a lookup failure too (not "another Project")', async () => {
      const { project, host, requestClose } = setup();
      const svg = await surface();
      project.current.mockImplementation(() => Promise.reject(new Error('ipc gone')));
      drawBox(svg, 10, 10, 40, 40);
      requestClose(1);
      expect(await screen.findByText(LOOKUP_TITLE)).toBeInTheDocument();
      expect(screen.queryByText(/เป็นของ Project อื่น/)).toBeNull();
      expect(host.saves(1)).toBe(0);
    }, 15_000);

    it('check again while it still fails: stays, still nothing saved', async () => {
      const { project, host, finals, requestClose } = setup();
      const svg = await surface();
      project.current.mockImplementation(async () => REFUSED);
      drawBox(svg, 10, 10, 40, 40);
      requestClose(1);
      await screen.findByText(LOOKUP_TITLE);
      const calls = project.current.mock.calls.length;
      await userEvent.click(screen.getByTestId('close-guard-lookup-retry'));
      await waitFor(() => {
        expect(project.current.mock.calls.length).toBe(calls + 1);
      });
      expect(await screen.findByText(LOOKUP_TITLE)).toBeInTheDocument();
      expect(host.saves(1)).toBe(0);
      expect(finals()).toEqual([]);
    }, 15_000);

    it('recovery: once the open Project is confirmed, check again saves into it and closes', async () => {
      const { project, open, work, finals, log, requestClose } = setup();
      const svg = await surface();
      project.current.mockImplementation(async () => REFUSED);
      drawBox(svg, 10, 10, 40, 40);
      requestClose(1);
      await screen.findByText(LOOKUP_TITLE);
      project.current.mockImplementation(async () => ({ ok: true as const, value: open }));
      await userEvent.click(screen.getByTestId('close-guard-lookup-retry'));
      await waitFor(() => {
        expect(finals()).toEqual([[1, 'close']]);
      });
      expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([[10, 10, 30, 30]]);
      expect(log.indexOf('saved:1:ok')).toBeLessThan(log.indexOf('answer:1:close'));
    }, 15_000);

    it('cross-Project protection: the lookup recovers but reports another Project, so nothing is sent', async () => {
      const other = openProject({ id: '7a3c2f4e-0000-4000-8000-000000000098', name: 'อีก Project (ตัวอย่าง)' });
      const { project, work, host, finals, requestClose } = setup();
      const svg = await surface();
      work.state.fail['annotation.saveShapes'] = CLASS_GONE;
      drawBox(svg, 10, 10, 40, 40);
      await waitFor(() => {
        expect(status()).toHaveTextContent(/บันทึกไม่สำเร็จ/);
      });
      delete work.state.fail['annotation.saveShapes'];
      const sent = host.saves(1);
      project.current.mockImplementation(async () => REFUSED);
      requestClose(1);
      await screen.findByText(LOOKUP_TITLE);
      project.current.mockImplementation(async () => ({ ok: true as const, value: other }));
      await userEvent.click(screen.getByTestId('close-guard-lookup-retry'));
      expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();
      expect(screen.getByText(/1 รูปเป็นของ Project อื่นที่ไม่ได้เปิดอยู่/)).toBeInTheDocument();
      expect(screen.getByTestId('close-guard-retry')).toBeDisabled();
      expect(host.saves(1)).toBe(sent);
      expect(finals()).toEqual([]);
    }, 15_000);

    it('exit without saving from the lookup failure still needs the confirmation; back returns there', async () => {
      const { project, finals, requestClose } = setup();
      const svg = await surface();
      project.current.mockImplementation(async () => REFUSED);
      drawBox(svg, 10, 10, 40, 40);
      requestClose(1);
      await screen.findByText(LOOKUP_TITLE);
      await userEvent.click(screen.getByTestId('close-guard-discard'));
      expect(screen.getByText('ออกโดยไม่บันทึก?')).toBeInTheDocument();
      expect(finals()).toEqual([]);
      await userEvent.click(screen.getByTestId('close-guard-back'));
      expect(screen.getByText(LOOKUP_TITLE)).toBeInTheDocument();
      await userEvent.click(screen.getByTestId('close-guard-discard'));
      await userEvent.click(screen.getByTestId('close-guard-discard-confirm'));
      expect(finals()).toEqual([[1, 'discard']]);
    }, 15_000);

    it('a lookup that never answers counts as failed after the timeout (nothing saved)', async () => {
      const { project, host, requestClose } = setup();
      const svg = await surface();
      drawBox(svg, 10, 10, 40, 40);
      project.current.mockImplementation(() => new Promise(() => undefined));
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        requestClose(1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_500);
        });
        expect(await screen.findByText(LOOKUP_TITLE)).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
      expect(host.saves(1)).toBe(0);
    }, 20_000);
  });

  it('cancel then retry with several failing pictures: both kept, then each saved once and closed', async () => {
    const { work, host, finals, requestClose } = setup();
    let svg = await surface();
    work.state.fail['annotation.saveShapes'] = CLASS_GONE;
    drawBox(svg, 10, 10, 40, 40);
    fireEvent.keyDown(screen.getByTestId('annotation-stage'), { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByText(/รูปที่ 2 จาก/)).toBeInTheDocument();
      expect(screen.getByTestId('shape-count')).toHaveTextContent('0 รายการในรูปนี้');
    });
    svg = await surface();
    drawBox(svg, 50, 10, 80, 40);
    requestClose(1);
    await screen.findByText(FAILED_TITLE);
    expect(screen.getByText(/การแก้ไข 2 รูปยังไม่ได้ลงไฟล์ Project/)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('close-guard-cancel'));
    expect(finals()).toEqual([[1, 'cancel']]);
    expect(work.state.shapes?.get(1)).toBeUndefined();
    expect(work.state.shapes?.get(2)).toBeUndefined();
    requestClose(2);
    await screen.findByText(FAILED_TITLE);
    expect(screen.getByText(/การแก้ไข 2 รูปยังไม่ได้ลงไฟล์ Project/)).toBeInTheDocument();
    delete work.state.fail['annotation.saveShapes'];
    const before = [host.saves(1), host.saves(2)];
    await userEvent.click(screen.getByTestId('close-guard-retry'));
    await waitFor(() => {
      expect(finals()).toEqual([
        [1, 'cancel'],
        [2, 'close'],
      ]);
    });
    expect(work.state.shapes?.get(1)?.map((s) => s.box)).toEqual([[10, 10, 30, 30]]);
    expect(work.state.shapes?.get(2)?.map((s) => s.box)).toEqual([[50, 10, 30, 30]]);
    expect([host.saves(1) - (before[0] ?? 0), host.saves(2) - (before[1] ?? 0)]).toEqual([1, 1]);
  }, 25_000);
});
