import type { AppInfo } from '../../../shared/ipc';
import type { LicenseContextValue } from '../license/LicenseContext';
import { editionLabel, stateMessage } from '../license/messages';
import { useLastSaved } from '../work/work';
import { NotificationCenter } from '../notify/NotificationCenter';
import { JobsButton } from './JobsPanel';

type Dot = 'ok' | 'warn' | 'error' | 'off';

/**
 * Status bar: AI Engine connection and licence state (BT-04.01.02), development badge and version.
 * Without a licence context (isolated rendering) it says the state is unknown rather than inventing one.
 */
export function StatusBar({ info, license }: { info: AppInfo | null; license: LicenseContextValue | null }) {
  const status = license?.status ?? null;
  const saved = useLastSaved();
  let engineText = 'ยังไม่เชื่อมต่อ';
  let engineDot: Dot = 'off';
  if (license?.engineError) {
    engineText = 'ไม่ตอบสนอง';
    engineDot = 'error';
  } else if (status) {
    engineText = 'เชื่อมต่อแล้ว';
    engineDot = 'ok';
  }

  let licenseText = 'ยังไม่ได้ตรวจสอบ';
  let licenseDot: Dot = 'off';
  if (status) {
    const msg = stateMessage(status);
    licenseText =
      status.usable || status.read_only ? `${editionLabel(status.edition)} · ${msg.short}` : msg.short;
    licenseDot = status.state === 'active' ? 'ok' : status.usable ? 'warn' : 'error';
  }

  return (
    <footer className="shell__status" aria-label="สถานะระบบ">
      <span className="shell__status-item" data-testid="status-engine">
        <span className="shell__dot" data-state={engineDot} aria-hidden="true" />
        AI Engine: {engineText}
      </span>
      <span className="shell__status-item" data-testid="status-license">
        <span className="shell__dot" data-state={licenseDot} aria-hidden="true" />
        สิทธิ์ใช้งาน: {licenseText}
      </span>
      <span
        className="shell__status-item"
        data-testid="status-saved"
        title="ทุกการเปลี่ยนแปลงบันทึกลง Project ทันที"
      >
        บันทึกอัตโนมัติ
        {saved
          ? ` · ล่าสุด ${saved.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
          : ''}
      </span>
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
