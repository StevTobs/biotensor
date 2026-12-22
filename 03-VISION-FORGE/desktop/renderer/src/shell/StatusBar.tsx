import type { AppInfo } from '../../../shared/ipc';
import { useAnnotationSaveState } from '../annotate/ShapeEditor';
import type { LicenseContextValue } from '../license/LicenseContext';
import { editionLabel, stateMessage } from '../license/messages';
import { useLastSaved } from '../work/work';
import { NotificationCenter } from '../notify/NotificationCenter';
import { JobsButton } from './JobsPanel';
import { locale, useT } from '../i18n';

type Dot = 'ok' | 'warn' | 'error' | 'off';

/**
 * Status bar: AI Engine connection and licence state (BT-04.01.02), development badge and version.
 * Without a licence context (isolated rendering) it says the state is unknown rather than inventing one.
 */
export function StatusBar({ info, license }: { info: AppInfo | null; license: LicenseContextValue | null }) {
  const status = license?.status ?? null;
  const saved = useLastSaved();
  const pending = useAnnotationSaveState();
  const tr = useT();
  let engineText = tr('ยังไม่เชื่อมต่อ', 'Not connected');
  let engineDot: Dot = 'off';
  if (license?.engineError) {
    engineText = tr('ไม่ตอบสนอง', 'Not responding');
    engineDot = 'error';
  } else if (status) {
    engineText = tr('เชื่อมต่อแล้ว', 'Connected');
    engineDot = 'ok';
  }

  let licenseText = tr('ยังไม่ได้ตรวจสอบ', 'Not checked');
  let licenseDot: Dot = 'off';
  if (status) {
    const msg = stateMessage(status);
    licenseText =
      status.usable || status.read_only ? `${editionLabel(status.edition)} · ${msg.short}` : msg.short;
    licenseDot = status.state === 'active' ? 'ok' : status.usable ? 'warn' : 'error';
  }

  return (
    <footer className="shell__status" aria-label={tr('สถานะระบบ', 'System status')}>
      <span className="shell__status-item" data-testid="status-engine">
        <span className="shell__dot" data-state={engineDot} aria-hidden="true" />
        AI Engine: {engineText}
      </span>
      <span className="shell__status-item" data-testid="status-license">
        <span className="shell__dot" data-state={licenseDot} aria-hidden="true" />
        {tr('สิทธิ์ใช้งาน', 'License')}: {licenseText}
      </span>
      {pending.pictures > 0 ? (
        // BUG-02: annotation edits the engine host has not confirmed; never shown as saved.
        <span
          className="shell__status-item"
          data-testid="status-saved"
          data-state={pending.failed ? 'failed' : 'pending'}
          role={pending.failed ? 'alert' : undefined}
          title={tr(
            'การแก้ไขยังอยู่ในโปรแกรม แต่ยังไม่ได้ลงไฟล์ Project',
            'The edits are kept in Vision Forge but are not in the Project file yet',
          )}
        >
          <span className="shell__dot" data-state={pending.failed ? 'error' : 'warn'} aria-hidden="true" />
          {pending.failed
            ? tr(
                `บันทึกไม่สำเร็จ · ${String(pending.pictures)} รูปยังไม่ได้ลงไฟล์ Project`,
                `Not saved · ${String(pending.pictures)} picture(s) not in the Project file yet`,
              )
            : pending.saving
              ? tr(
                  `กำลังบันทึก · ${String(pending.pictures)} รูป`,
                  `Saving · ${String(pending.pictures)} picture(s)`,
                )
              : tr(
                  `รอบันทึก · ${String(pending.pictures)} รูป`,
                  `Waiting to save · ${String(pending.pictures)} picture(s)`,
                )}
        </span>
      ) : (
        <span
          className="shell__status-item"
          data-testid="status-saved"
          data-state="saved"
          title={tr('ทุกการเปลี่ยนแปลงบันทึกลง Project ทันที', 'Every change is saved to the Project immediately')}
        >
          {tr('บันทึกอัตโนมัติ', 'Auto Save')}
          {saved
            ? ` · ${tr('ล่าสุด', 'last')} ${saved.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : ''}
        </span>
      )}
      <JobsButton />
      {window.forge && <NotificationCenter license={status} />}
      <span className="shell__spacer" />
      {info?.development && <span className="bt-badge bt-badge--warning">Development</span>}
      <span className="bt-num" data-testid="status-version">
        {info ? `v${info.version}` : ''}
      </span>
    </footer>
  );
}
