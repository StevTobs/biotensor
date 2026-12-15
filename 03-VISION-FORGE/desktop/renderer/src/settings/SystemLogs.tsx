import { useState } from 'react';
import { useT } from '../i18n';

/** BT-04.01.16 System Logs on the Settings page: recent lines, open the folder, export for support. */
export function SystemLogs() {
  const tr = useT();
  const [lines, setLines] = useState<string[] | null>(null);
  const [exported, setExported] = useState<boolean | null>(null);
  const app = window.forge?.app;
  if (!app) return null;
  return (
    <section className="app-settings bt-card" aria-labelledby="logs-title" data-testid="system-logs">
      <h2 id="logs-title" className="bt-h3">
        {tr('บันทึกระบบ (System Logs)', 'System Logs')}
      </h2>
      <p className="bt-caption">
        {tr(
          'เก็บในเครื่องนี้ 14 วัน ไม่มีรหัสผ่าน token หรืออีเมล และไม่ถูกส่งออกไปไหน จนกว่าคุณจะ Export เอง',
          'Kept on this computer for 14 days. They contain no passwords, tokens or email addresses, and are not sent anywhere unless you Export them.',
        )}
      </p>
      <div className="app-settings__row">
        <button
          type="button"
          className="bt-btn bt-btn--secondary bt-btn--sm"
          data-testid="logs-show"
          onClick={() => void app.recentLogs().then(setLines)}
        >
          {lines ? tr('โหลดใหม่', 'Reload') : tr('แสดงรายการล่าสุด', 'Show recent entries')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          data-testid="logs-open"
          onClick={() => void app.openLogsFolder()}
        >
          {tr('เปิดโฟลเดอร์ Log', 'Open Log folder')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          data-testid="logs-export"
          onClick={() => void app.exportLogs().then(setExported)}
        >
          {tr('Export Log สำหรับฝ่ายสนับสนุน…', 'Export Log for support…')}
        </button>
      </div>
      {exported === true && (
        <p className="bt-alert bt-alert--success" role="status" data-testid="logs-exported">
          {tr('บันทึกไฟล์ Log แล้ว', 'Log file saved')}
        </p>
      )}
      {lines && (
        <pre className="app-settings__logs" data-testid="logs-lines" tabIndex={0}>
          {lines.length ? lines.join('\n') : tr('ยังไม่มีบันทึก', 'No entries yet')}
        </pre>
      )}
    </section>
  );
}
