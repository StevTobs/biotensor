/**
 * Licence details and device transfer, in Settings (BT-04.01.02).
 * "ย้ายเครื่อง" frees this computer's seat on the server so the licence can be activated on another one.
 */
import { useRef, useState } from 'react';
import { useLicense } from './LicenseContext';
import { editionLabel, errorMessage, formatDate, stateMessage } from './messages';

export function LicensePanel() {
  const { status, refresh, apply } = useLicense();
  const [busy, setBusy] = useState<'refresh' | 'deactivate' | null>(null);
  const [note, setNote] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  if (!status) return null;
  const msg = stateMessage(status);
  const maxNodes = status.limits['forge.workflow.max_ai_nodes'];

  async function onRefresh(): Promise<void> {
    setBusy('refresh');
    setNote(null);
    try {
      const e = await refresh();
      setNote(e ? { tone: 'danger', text: errorMessage(e) } : { tone: 'success', text: 'ตรวจสอบแล้ว' });
    } finally {
      setBusy(null);
    }
  }

  async function onDeactivate(): Promise<void> {
    dialogRef.current?.close();
    const bridge = window.forge;
    if (!bridge) return;
    setBusy('deactivate');
    setNote(null);
    try {
      const r = await bridge.license.deactivate();
      if (r.ok) apply(r.value);
      else setNote({ tone: 'danger', text: errorMessage(r.error) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className="bt-card license-panel"
      aria-labelledby="license-panel-title"
      data-testid="license-panel"
    >
      <h2 id="license-panel-title" className="bt-h3">
        สิทธิ์ใช้งาน
      </h2>
      <dl className="license-panel__grid">
        <dt>สถานะ</dt>
        <dd data-testid="license-panel-state">{msg.short}</dd>
        <dt>รุ่น</dt>
        <dd>Vision Forge {editionLabel(status.edition)}</dd>
        <dt>License หมดอายุ</dt>
        <dd>{status.license_expires_at ? formatDate(status.license_expires_at) : 'ไม่มีวันหมดอายุ'}</dd>
        <dt>ใช้งานออฟไลน์ได้ถึง</dt>
        <dd>{formatDate(status.expires_at)}</dd>
        <dt>ตรวจสอบรอบถัดไป</dt>
        <dd>{formatDate(status.refresh_after)}</dd>
        <dt>AI Node ใน Workflow</dt>
        <dd data-testid="license-panel-nodes">
          {maxNodes === undefined || maxNodes === 0
            ? 'ใช้ไม่ได้'
            : maxNodes === -1
              ? 'ไม่จำกัด'
              : `สูงสุด ${String(maxNodes)} ตัว`}
        </dd>
      </dl>
      {note && (
        <div className={`bt-alert bt-alert--${note.tone}`} role="status">
          <span aria-hidden="true">{note.tone === 'success' ? '✓' : '!'}</span>
          <div>{note.text}</div>
        </div>
      )}
      <div className="license-panel__actions">
        <button
          type="button"
          className="bt-btn bt-btn--secondary"
          disabled={busy !== null}
          onClick={() => void onRefresh()}
        >
          {busy === 'refresh' ? 'กำลังตรวจสอบ…' : 'ตรวจสอบสิทธิ์ตอนนี้'}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--danger"
          disabled={busy !== null}
          onClick={() => dialogRef.current?.showModal()}
        >
          {busy === 'deactivate' ? 'กำลังยกเลิก…' : 'ย้ายเครื่อง (ยกเลิกการเปิดใช้งานบนเครื่องนี้)'}
        </button>
      </div>
      <dialog ref={dialogRef} className="bt-modal" aria-labelledby="deactivate-title">
        <h3 id="deactivate-title" className="bt-h3">
          ยกเลิกการเปิดใช้งานบนเครื่องนี้?
        </h3>
        <p>
          เครื่องนี้จะใช้งาน Vision Forge ไม่ได้จนกว่าจะเปิดใช้งานใหม่ และ License จะว่างให้เปิดใช้งานบนเครื่องอื่น Project
          บนเครื่องนี้ไม่ถูกลบ ต้องเชื่อมต่ออินเทอร์เน็ต
        </p>
        <div className="bt-modal__actions">
          <button type="button" className="bt-btn bt-btn--ghost" onClick={() => dialogRef.current?.close()}>
            ยกเลิก
          </button>
          <button type="button" className="bt-btn bt-btn--danger" onClick={() => void onDeactivate()}>
            ยืนยันย้ายเครื่อง
          </button>
        </div>
      </dialog>
    </section>
  );
}
