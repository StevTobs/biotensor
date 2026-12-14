/**
 * Create Project dialog (BT-04.01.04).
 * Name, task type and storage folder. Task types the licence does not include are shown but cannot be chosen
 * (decided by `can()` on the licence's feature keys, never by edition name). Everything stays on this computer.
 */
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import type { ForgeError, LicenseStatus, ProjectSummary, ProjectTask } from '../../../shared/ipc';
import { LINKS } from '../license/messages';
import {
  NAME_MAX,
  TASK_OPTIONS,
  isTaskIncluded,
  nameProblem,
  previewPath,
  projectErrorMessage,
} from './project';

interface Props {
  open: boolean;
  status: LicenseStatus | null;
  onClose: () => void;
  onCreated: (project: ProjectSummary) => void;
}

export function CreateProjectDialog({ open, status, onClose, onCreated }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const firstIncluded = TASK_OPTIONS.find((o) => isTaskIncluded(status, o))?.task ?? null;
  const [selected, setTask] = useState<ProjectTask | null>(null);
  const [location, setLocation] = useState<string | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ForgeError | null>(null);
  // A task the licence does not include is never kept selected (the licence can change while open).
  const selectedIncluded = TASK_OPTIONS.some((o) => o.task === selected && isTaskIncluded(status, o));
  const task = selectedIncluded ? selected : firstIncluded;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      nameRef.current?.focus();
    } else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open || location !== null) return;
    const run = { cancelled: false };
    void (async () => {
      const res = await window.forge?.project.defaultLocation();
      if (run.cancelled || !res) return;
      if (res.ok) setLocation(res.value);
      else setLocationError(projectErrorMessage(res.error));
    })();
    return () => {
      run.cancelled = true;
    };
  }, [open, location]);

  const problem = nameProblem(name);
  const canSubmit = !busy && problem === null && task !== null && location !== null;

  async function chooseLocation(): Promise<void> {
    const picked = await window.forge?.project.chooseLocation();
    if (picked) {
      setLocation(picked);
      setLocationError(null);
      setError(null);
    }
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (!canSubmit || !window.forge) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.forge.project.create({ name: name.trim(), task, location });
      if (res.ok) {
        setName('');
        setTouched(false);
        onCreated(res.value);
      } else setError(res.error);
    } finally {
      setBusy(false);
    }
  }

  const lockedTasks = TASK_OPTIONS.some((o) => !isTaskIncluded(status, o));
  const showProblem = touched || name.length > 0;

  return (
    <dialog
      ref={ref}
      className="bt-modal project-dialog"
      aria-labelledby={`${ids}-title`}
      data-testid="create-project-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          void submit(e);
        }}
        noValidate
      >
        <h2 id={`${ids}-title`} className="bt-h3">
          สร้าง Project ใหม่
        </h2>
        <p className="bt-caption">
          Project เก็บภาพ Annotation และโมเดลไว้ในโฟลเดอร์บนเครื่องนี้เท่านั้น ไม่ถูกส่งขึ้น Cloud
        </p>

        <div className="bt-field">
          <label htmlFor={`${ids}-name`} className="bt-label">
            ชื่อ Project
          </label>
          <input
            ref={nameRef}
            id={`${ids}-name`}
            className="bt-input"
            value={name}
            maxLength={NAME_MAX + 20}
            autoComplete="off"
            aria-invalid={showProblem && problem !== null}
            aria-describedby={`${ids}-name-help`}
            data-testid="project-name-input"
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            onBlur={() => {
              setTouched(true);
            }}
          />
          <p id={`${ids}-name-help`} className="bt-caption" data-testid="project-name-help">
            {showProblem && problem ? (
              <span className="project-dialog__problem">{problem}</span>
            ) : (
              `ใช้เป็นชื่อโฟลเดอร์ด้วย ไม่เกิน ${String(NAME_MAX)} ตัวอักษร`
            )}
          </p>
        </div>

        <fieldset className="project-dialog__tasks">
          <legend className="bt-label">ประเภทงาน</legend>
          {TASK_OPTIONS.map((o) => {
            const included = isTaskIncluded(status, o);
            return (
              <label
                key={o.task}
                className="project-dialog__task"
                data-included={included}
                data-testid={`project-task-${o.task}`}
              >
                <input
                  type="radio"
                  name={`${ids}-task`}
                  value={o.task}
                  checked={task === o.task}
                  disabled={!included || busy}
                  onChange={() => {
                    setTask(o.task);
                    setError(null);
                  }}
                />
                <span>
                  <strong>{o.label}</strong>
                  <span className="bt-caption">{o.description}</span>
                  {!included && <span className="bt-badge bt-badge--neutral">ไม่รวมในสิทธิ์ของคุณ</span>}
                </span>
              </label>
            );
          })}
          {lockedTasks && (
            <button
              type="button"
              className="bt-btn bt-btn--ghost bt-btn--sm"
              onClick={() => void window.forge?.shell.openExternal(LINKS.contactSales)}
            >
              ต้องการงานประเภทอื่น · ติดต่อฝ่ายขาย
            </button>
          )}
          {firstIncluded === null && (
            <p className="project-dialog__problem">สิทธิ์ใช้งานของคุณยังไม่รวมงานประเภทใด</p>
          )}
        </fieldset>

        <div className="bt-field">
          <span className="bt-label" id={`${ids}-location-label`}>
            ตำแหน่งที่เก็บ
          </span>
          <div className="project-dialog__location">
            <code
              className="bt-mono"
              aria-labelledby={`${ids}-location-label`}
              data-testid="project-location"
            >
              {location ?? (locationError ? '-' : 'กำลังเตรียม…')}
            </code>
            <button
              type="button"
              className="bt-btn bt-btn--secondary bt-btn--sm"
              disabled={busy}
              onClick={() => void chooseLocation()}
            >
              เลือกโฟลเดอร์…
            </button>
          </div>
          {locationError && <p className="project-dialog__problem">{locationError}</p>}
          {location && problem === null && (
            <p className="bt-caption" data-testid="project-path-preview">
              จะสร้างที่ <span className="bt-mono">{previewPath(location, name)}</span>
            </p>
          )}
        </div>

        {error && (
          <div className="bt-alert bt-alert--danger" role="alert" data-testid="project-error">
            <span aria-hidden="true">!</span>
            <div>{projectErrorMessage(error)}</div>
          </div>
        )}

        <div className="bt-modal__actions">
          <button type="button" className="bt-btn bt-btn--ghost" disabled={busy} onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="submit"
            className="bt-btn bt-btn--primary"
            disabled={!canSubmit}
            aria-busy={busy}
            data-testid="project-create-submit"
          >
            {busy ? 'กำลังสร้าง…' : 'สร้าง Project'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
