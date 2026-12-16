/**
 * Licence details and device transfer, in Settings (BT-04.01.02).
 * "ย้ายเครื่อง" frees this computer's seat on the server so the licence can be activated on another one.
 */
import { useRef, useState } from 'react';
import { useT } from '../i18n';
import { useLicense } from './LicenseContext';
import { educationNotice, editionLabel, errorMessage, formatDate, stateMessage } from './messages';

export function LicensePanel() {
  const { status, refresh, apply } = useLicense();
  const [busy, setBusy] = useState<'refresh' | 'deactivate' | null>(null);
  const [note, setNote] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const tr = useT();
  if (!status) return null;
  const msg = stateMessage(status);
  const maxNodes = status.limits['forge.workflow.max_ai_nodes'];

  async function onRefresh(): Promise<void> {
    setBusy('refresh');
    setNote(null);
    try {
      const e = await refresh(true);
      setNote(
        e
          ? { tone: 'danger', text: errorMessage(e) }
          : { tone: 'success', text: tr('ตรวจสอบแล้ว', 'Checked') },
      );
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
        {tr('สิทธิ์ใช้งาน', 'License')}
      </h2>
      <dl className="license-panel__grid">
        <dt>{tr('สถานะ', 'Status')}</dt>
        <dd data-testid="license-panel-state">{msg.short}</dd>
        <dt>{tr('รุ่น', 'Edition')}</dt>
        <dd>
          Vision Forge {editionLabel(status.edition)}
          {educationNotice(status.edition) ? (
            <span className="bt-caption" data-testid="license-panel-education">
              {' · '}
              {educationNotice(status.edition)}
            </span>
          ) : null}
        </dd>
        <dt>{tr('License หมดอายุ', 'License expires')}</dt>
        <dd>
          {status.license_expires_at ? formatDate(status.license_expires_at) : tr('ไม่มีวันหมดอายุ', 'Never')}
        </dd>
        <dt>{tr('ใช้งานออฟไลน์ได้ถึง', 'Offline use until')}</dt>
        <dd>{formatDate(status.expires_at)}</dd>
        <dt>{tr('ตรวจสอบรอบถัดไป', 'Next check')}</dt>
        <dd>{formatDate(status.refresh_after)}</dd>
        <dt>{tr('AI Node ใน Workflow', 'AI Nodes in Workflow')}</dt>
        <dd data-testid="license-panel-nodes">
          {maxNodes === undefined || maxNodes === 0
            ? tr('ใช้ไม่ได้', 'Not available')
            : maxNodes === -1
              ? tr('ไม่จำกัด', 'Unlimited')
              : tr(`สูงสุด ${String(maxNodes)} ตัว`, `Up to ${String(maxNodes)}`)}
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
          {busy === 'refresh' ? tr('กำลังตรวจสอบ…', 'Checking…') : tr('ตรวจสอบสิทธิ์ตอนนี้', 'Check License now')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--danger"
          disabled={busy !== null}
          onClick={() => dialogRef.current?.showModal()}
        >
          {busy === 'deactivate'
            ? tr('กำลังยกเลิก…', 'Deactivating…')
            : tr('ย้ายเครื่อง (ยกเลิกการเปิดใช้งานบนเครื่องนี้)', 'Transfer (deactivate on this computer)')}
        </button>
      </div>
      <dialog ref={dialogRef} className="bt-modal" aria-labelledby="deactivate-title">
        <h3 id="deactivate-title" className="bt-h3">
          {tr('ยกเลิกการเปิดใช้งานบนเครื่องนี้?', 'Deactivate on this computer?')}
        </h3>
        <p>
          {tr(
            'เครื่องนี้จะใช้งาน Vision Forge ไม่ได้จนกว่าจะเปิดใช้งานใหม่ และ License จะว่างให้เปิดใช้งานบนเครื่องอื่น Project บนเครื่องนี้ไม่ถูกลบ ต้องเชื่อมต่ออินเทอร์เน็ต',
            'Vision Forge will not work on this computer until it is activated again, and the License will be free to activate on another computer. Projects on this computer are not deleted. An internet connection is required.',
          )}
        </p>
        <div className="bt-modal__actions">
          <button type="button" className="bt-btn bt-btn--ghost" onClick={() => dialogRef.current?.close()}>
            {tr('ยกเลิก', 'Cancel')}
          </button>
          <button type="button" className="bt-btn bt-btn--danger" onClick={() => void onDeactivate()}>
            {tr('ยืนยันย้ายเครื่อง', 'Confirm transfer')}
          </button>
        </div>
      </dialog>
    </section>
  );
}
