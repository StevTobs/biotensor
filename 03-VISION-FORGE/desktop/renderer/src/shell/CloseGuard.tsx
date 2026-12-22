import { useCallback, useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import type { CloseAnswer } from '../../../shared/ipc';
import {
  hasUnfinishedShape,
  saveBeforeClose,
  saveErrorMessage,
  unsavedPictureCount,
  type CloseSave,
} from '../annotate/ShapeEditor';
import { useT } from '../i18n';

/**
 * BUG-02 P0 (BT-04.04): answers the main process before the app closes. With annotation edits the engine host
 * has not confirmed, it saves them first and lets the app close only when the host confirmed all of them.
 * If the save fails the user picks Retry Save, Cancel Close (edits kept) or Exit Without Saving, which needs a
 * second, explicit confirmation. Edits are never dropped silently, and there is only ever one dialog.
 *
 * Edits are saved only into the Project the host confirms is open. When that cannot be checked (the lookup
 * fails or times out) nothing is saved: the edits stay, and the user can check again (which saves only once
 * the identity is confirmed), cancel, or exit without saving.
 *
 * A shape still being drawn (polygon points placed but not closed) is in no save: the app does not close over
 * it without asking either; the user goes back to finish it or confirms exiting without it.
 */
type Problem =
  { kind: 'failed'; result: CloseSave } | { kind: 'lookup'; pictures: number } | { kind: 'drawing' };
type Phase =
  | { kind: 'idle' }
  | { kind: 'saving'; pictures: number }
  | Problem
  | { kind: 'confirm'; pictures: number; back: Problem };

/** How long the check of the open Project may take before it counts as failed. */
export const PROJECT_LOOKUP_TIMEOUT_MS = 10_000;

type Lookup = { ok: true; projectId: string | null } | { ok: false };

/**
 * The Project the host saves into right now. `projectId: null` = the host answered that no Project is open;
 * `ok: false` = the host could not be asked (error, refusal or timeout): nothing may be saved then.
 */
async function lookupOpenProject(): Promise<Lookup> {
  const bridge = window.forge?.project;
  if (!bridge) return { ok: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Lookup>((resolve) => {
    timer = setTimeout(() => {
      resolve({ ok: false });
    }, PROJECT_LOOKUP_TIMEOUT_MS);
  });
  const ask = bridge.current().then(
    (res): Lookup => (res.ok ? { ok: true, projectId: res.value?.id ?? null } : { ok: false }),
    (): Lookup => ({ ok: false }),
  );
  try {
    return await Promise.race([ask, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function answer(id: number, decision: CloseAnswer, pictures: number): void {
  window.forge?.app.answerClose(id, decision, pictures);
}

export function CloseGuard() {
  const tr = useT();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  /** The close request being handled; null when none. */
  const request = useRef<number | null>(null);
  /** Bumped on cancel / retry, so the result of an older save attempt is ignored. */
  const attempt = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);

  const trySave = useCallback(async (): Promise<void> => {
    attempt.current += 1;
    const mine = attempt.current;
    setPhase({ kind: 'saving', pictures: unsavedPictureCount() });
    const lookup = await lookupOpenProject();
    if (!lookup.ok) {
      // Which Project is open is unknown: save nothing (edits could land in the wrong Project), keep them.
      if (attempt.current === mine && request.current !== null)
        setPhase({ kind: 'lookup', pictures: unsavedPictureCount() });
      return;
    }
    if (attempt.current !== mine) return;
    const result = await saveBeforeClose(lookup.projectId);
    // Close cancelled (or retried) meanwhile: this result is not the answer any more. A newer close request
    // that came during the save is answered here, under its own id.
    const id = request.current;
    if (attempt.current !== mine || id === null) return;
    if (result.left === 0 && result.otherProjects === 0) {
      // the host confirmed every edit; a shape still being drawn is asked about first
      if (hasUnfinishedShape()) {
        setPhase({ kind: 'drawing' });
        return;
      }
      request.current = null;
      setPhase({ kind: 'idle' });
      answer(id, 'close', 0);
    } else setPhase({ kind: 'failed', result });
  }, []);

  useEffect(() => {
    const app = window.forge?.app;
    if (!app) return;
    return app.onCloseRequest((id) => {
      if (request.current !== null) {
        // Still handling an earlier request: follow the new id, keep the one dialog.
        request.current = id;
        answer(id, 'busy', unsavedPictureCount());
        return;
      }
      const pictures = unsavedPictureCount();
      const drawingNow = hasUnfinishedShape();
      if (pictures === 0 && !drawingNow) {
        answer(id, 'close', 0);
        return;
      }
      request.current = id;
      answer(id, 'busy', pictures);
      if (pictures > 0) void trySave();
      else setPhase({ kind: 'drawing' });
    });
  }, [trySave]);

  const open = phase.kind !== 'idle';
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  const cancelClose = (): void => {
    const id = request.current;
    if (id === null) return;
    attempt.current += 1;
    request.current = null;
    setPhase({ kind: 'idle' });
    answer(id, 'cancel', unsavedPictureCount());
  };
  const retry = (): void => {
    if (request.current !== null) void trySave();
  };
  const discard = (): void => {
    const id = request.current;
    if (id === null) return;
    attempt.current += 1;
    request.current = null;
    setPhase({ kind: 'idle' });
    answer(id, 'discard', unsavedPictureCount());
  };
  /** Escape: never closes the app; it backs out of the confirmation, otherwise cancels the close. */
  const onEscape = (e: SyntheticEvent<HTMLDialogElement>): void => {
    e.preventDefault();
    if (phase.kind === 'confirm') setPhase(phase.back);
    else cancelClose();
  };

  let body: ReactNode = null;
  if (phase.kind === 'saving') {
    body = (
      <>
        <h3 id="close-guard-title" className="bt-h3">
          {tr('กำลังบันทึกก่อนปิดโปรแกรม', 'Saving before closing')}
        </h3>
        <p>
          {tr(
            `กำลังบันทึกการแก้ไข ${String(phase.pictures)} รูป โปรแกรมจะปิดเองเมื่อบันทึกเสร็จ`,
            `Saving edits on ${String(phase.pictures)} picture(s). Vision Forge closes when the save is done.`,
          )}
        </p>
        <div className="bt-modal__actions">
          <button
            type="button"
            className="bt-btn bt-btn--ghost"
            data-testid="close-guard-cancel"
            onClick={cancelClose}
          >
            {tr('ยกเลิกการปิด', 'Cancel close')}
          </button>
        </div>
      </>
    );
  } else if (phase.kind === 'failed') {
    const { left, otherProjects, error } = phase.result;
    body = (
      <>
        <h3 id="close-guard-title" className="bt-h3">
          {tr('บันทึกไม่สำเร็จ ยังไม่ได้ปิดโปรแกรม', 'Could not save. Vision Forge is still open')}
        </h3>
        <p>
          {tr(
            `การแก้ไข ${String(left + otherProjects)} รูปยังไม่ได้ลงไฟล์ Project และยังอยู่ครบ`,
            `Edits on ${String(left + otherProjects)} picture(s) are not in the Project file yet. They are all still here.`,
          )}
        </p>
        {error && (
          <p role="alert" data-testid="close-guard-error">
            {saveErrorMessage(error)}
          </p>
        )}
        {hasUnfinishedShape() && (
          <p data-testid="close-guard-also-drawing">
            {tr(
              'และมีรูปร่างที่ยังวาดไม่เสร็จ ซึ่งยังไม่ได้บันทึก',
              'There is also a shape that is not finished and not saved.',
            )}
          </p>
        )}
        {otherProjects > 0 && (
          <p>
            {tr(
              `${String(otherProjects)} รูปเป็นของ Project อื่นที่ไม่ได้เปิดอยู่ จะบันทึกได้เมื่อเปิด Project นั้น`,
              `${String(otherProjects)} picture(s) belong to another Project that is not open. They can be saved after opening that Project.`,
            )}
          </p>
        )}
        <div className="bt-modal__actions">
          <button
            type="button"
            className="bt-btn bt-btn--danger"
            data-testid="close-guard-discard"
            onClick={() => {
              setPhase({ kind: 'confirm', pictures: left + otherProjects, back: phase });
            }}
          >
            {tr('ออกโดยไม่บันทึก', 'Exit without saving')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--ghost"
            data-testid="close-guard-cancel"
            onClick={cancelClose}
          >
            {tr('ยกเลิกการปิด', 'Cancel close')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--primary"
            data-testid="close-guard-retry"
            disabled={left === 0}
            onClick={retry}
          >
            {tr('ลองบันทึกอีกครั้ง', 'Retry save')}
          </button>
        </div>
      </>
    );
  } else if (phase.kind === 'lookup') {
    body = (
      <>
        <h3 id="close-guard-title" className="bt-h3">
          {tr(
            'ตรวจสอบ Project ไม่ได้ ยังไม่ได้ปิดโปรแกรม',
            'Could not check the Project. Vision Forge is still open',
          )}
        </h3>
        <p>
          {tr(
            `การแก้ไข ${String(phase.pictures)} รูปยังไม่ได้ลงไฟล์ Project และยังอยู่ครบ`,
            `Edits on ${String(phase.pictures)} picture(s) are not in the Project file yet. They are all still here.`,
          )}
        </p>
        {hasUnfinishedShape() && (
          <p data-testid="close-guard-also-drawing">
            {tr(
              'และมีรูปร่างที่ยังวาดไม่เสร็จ ซึ่งยังไม่ได้บันทึก',
              'There is also a shape that is not finished and not saved.',
            )}
          </p>
        )}
        <p role="alert" data-testid="close-guard-lookup-error">
          {tr(
            'ตรวจสอบไม่ได้ว่า Project ไหนเปิดอยู่ จึงยังไม่บันทึก เพื่อไม่ให้การแก้ไขไปลง Project ผิด ลองตรวจสอบอีกครั้ง',
            'Vision Forge could not check which Project is open, so nothing was saved: the edits must not go into the wrong Project. Check again.',
          )}
        </p>
        <div className="bt-modal__actions">
          <button
            type="button"
            className="bt-btn bt-btn--danger"
            data-testid="close-guard-discard"
            onClick={() => {
              setPhase({ kind: 'confirm', pictures: phase.pictures, back: phase });
            }}
          >
            {tr('ออกโดยไม่บันทึก', 'Exit without saving')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--ghost"
            data-testid="close-guard-cancel"
            onClick={cancelClose}
          >
            {tr('ยกเลิกการปิด', 'Cancel close')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--primary"
            data-testid="close-guard-lookup-retry"
            onClick={retry}
          >
            {tr('ตรวจสอบ Project อีกครั้ง', 'Check the Project again')}
          </button>
        </div>
      </>
    );
  } else if (phase.kind === 'drawing') {
    body = (
      <>
        <h3 id="close-guard-title" className="bt-h3">
          {tr('ยังวาดรูปร่างไม่เสร็จ ยังไม่ได้ปิดโปรแกรม', 'A shape is not finished. Vision Forge is still open')}
        </h3>
        <p data-testid="close-guard-drawing">
          {tr(
            'รูปร่างที่กำลังวาดอยู่ยังไม่ได้บันทึก ถ้าปิดตอนนี้จะหายไป กลับไปวาดให้เสร็จ (คลิกจุดแรกหรือกด Enter) แล้วปิดอีกครั้ง',
            'The shape being drawn is not saved and would be lost. Go back and finish it (click the first point or press Enter), then close again.',
          )}
        </p>
        <div className="bt-modal__actions">
          <button
            type="button"
            className="bt-btn bt-btn--danger"
            data-testid="close-guard-discard"
            onClick={() => {
              setPhase({ kind: 'confirm', pictures: unsavedPictureCount(), back: phase });
            }}
          >
            {tr('ออกโดยไม่บันทึก', 'Exit without saving')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--primary"
            data-testid="close-guard-cancel"
            onClick={cancelClose}
          >
            {tr('กลับไปวาดต่อ', 'Go back to drawing')}
          </button>
        </div>
      </>
    );
  } else if (phase.kind === 'confirm') {
    const total = phase.pictures;
    const back = phase.back;
    const drawingNow = hasUnfinishedShape();
    body = (
      <>
        <h3 id="close-guard-title" className="bt-h3">
          {tr('ออกโดยไม่บันทึก?', 'Exit without saving?')}
        </h3>
        {total > 0 && (
          <p>
            {tr(
              `การแก้ไข ${String(total)} รูปที่ยังไม่ได้บันทึกจะหายถาวร กู้คืนไม่ได้`,
              `Unsaved edits on ${String(total)} picture(s) will be lost for good. This cannot be undone.`,
            )}
          </p>
        )}
        {drawingNow && (
          <p data-testid="close-guard-confirm-drawing">
            {tr(
              'รูปร่างที่ยังวาดไม่เสร็จจะหายถาวร กู้คืนไม่ได้',
              'The unfinished shape will be lost for good. This cannot be undone.',
            )}
          </p>
        )}
        <div className="bt-modal__actions">
          <button
            type="button"
            className="bt-btn bt-btn--ghost"
            data-testid="close-guard-back"
            onClick={() => {
              setPhase(back);
            }}
          >
            {tr('กลับ', 'Back')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--danger"
            data-testid="close-guard-discard-confirm"
            onClick={discard}
          >
            {tr('ยืนยัน ออกโดยไม่บันทึก', 'Confirm: exit without saving')}
          </button>
        </div>
      </>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="bt-modal"
      data-testid="close-guard"
      aria-labelledby="close-guard-title"
      onCancel={onEscape}
    >
      {body}
    </dialog>
  );
}
