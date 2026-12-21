import { useCallback, useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import type { CloseAnswer } from '../../../shared/ipc';
import { saveBeforeClose, unsavedPictureCount, type CloseSave } from '../annotate/ShapeEditor';
import { useT } from '../i18n';
import { workErrorMessage } from '../work/work';

/**
 * BUG-02 P0 (BT-04.04): answers the main process before the app closes. With annotation edits the engine host
 * has not confirmed, it saves them first and lets the app close only when the host confirmed all of them.
 * If the save fails the user picks Retry Save, Cancel Close (edits kept) or Exit Without Saving, which needs a
 * second, explicit confirmation. Edits are never dropped silently, and there is only ever one dialog.
 */
type Phase =
  | { kind: 'idle' }
  | { kind: 'saving'; pictures: number }
  | { kind: 'failed'; result: CloseSave }
  | { kind: 'confirm'; result: CloseSave };

/** The Project the host saves into right now (null when none is open or the host cannot tell). */
async function openProjectId(): Promise<string | null> {
  try {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.id : null;
  } catch {
    return null;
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
    const result = await saveBeforeClose(await openProjectId());
    // Close cancelled (or retried) meanwhile: this result is not the answer any more. A newer close request
    // that came during the save is answered here, under its own id.
    const id = request.current;
    if (attempt.current !== mine || id === null) return;
    if (result.left === 0 && result.otherProjects === 0) {
      // the host confirmed every edit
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
      if (pictures === 0) {
        answer(id, 'close', 0);
        return;
      }
      request.current = id;
      answer(id, 'busy', pictures);
      void trySave();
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
    if (phase.kind === 'confirm') setPhase({ kind: 'failed', result: phase.result });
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
            {workErrorMessage(error)}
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
              setPhase({ kind: 'confirm', result: phase.result });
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
  } else if (phase.kind === 'confirm') {
    const total = phase.result.left + phase.result.otherProjects;
    body = (
      <>
        <h3 id="close-guard-title" className="bt-h3">
          {tr('ออกโดยไม่บันทึก?', 'Exit without saving?')}
        </h3>
        <p>
          {tr(
            `การแก้ไข ${String(total)} รูปที่ยังไม่ได้บันทึกจะหายถาวร กู้คืนไม่ได้`,
            `Unsaved edits on ${String(total)} picture(s) will be lost for good. This cannot be undone.`,
          )}
        </p>
        <div className="bt-modal__actions">
          <button
            type="button"
            className="bt-btn bt-btn--ghost"
            data-testid="close-guard-back"
            onClick={() => {
              setPhase({ kind: 'failed', result: phase.result });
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
