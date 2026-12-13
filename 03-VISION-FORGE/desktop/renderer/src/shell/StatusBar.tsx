import type { AppInfo } from '../../../shared/ipc';

/**
 * Status bar. Engine and licence are not connected in BT-04.01.01: the bar says so plainly instead of
 * showing an invented state. BT-04.01.02 (Login / Activation) and the engine RPC step fill these in.
 */
export function StatusBar({ info }: { info: AppInfo | null }) {
  return (
    <footer className="shell__status" aria-label="สถานะระบบ">
      <span className="shell__status-item" data-testid="status-engine">
        <span className="shell__dot" data-state="off" aria-hidden="true" />
        AI Engine: ยังไม่เชื่อมต่อ
      </span>
      <span className="shell__status-item" data-testid="status-license">
        <span className="shell__dot" data-state="off" aria-hidden="true" />
        สิทธิ์ใช้งาน: ยังไม่ได้ตรวจสอบ
      </span>
      <span className="shell__spacer" />
      {info?.development && <span className="bt-badge bt-badge--warning">Development</span>}
      <span className="bt-num" data-testid="status-version">
        {info ? `v${info.version}` : ''}
      </span>
    </footer>
  );
}
