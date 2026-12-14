import { useState } from 'react';

/** BT-04.01.16 System Logs on the Settings page: recent lines, open the folder, export for support. */
export function SystemLogs() {
  const [lines, setLines] = useState<string[] | null>(null);
  const [exported, setExported] = useState<boolean | null>(null);
  const app = window.forge?.app;
  if (!app) return null;
  return (
    <section className="app-settings bt-card" aria-labelledby="logs-title" data-testid="system-logs">
      <h2 id="logs-title" className="bt-h3">
        บันทึกระบบ (System Logs)
      </h2>
      <p className="bt-caption">
        เก็บในเครื่องนี้ 14 วัน ไม่มีรหัสผ่าน token หรืออีเมล และไม่ถูกส่งออกไปไหน จนกว่าคุณจะ Export เอง
      </p>
      <div className="app-settings__row">
        <button
          type="button"
          className="bt-btn bt-btn--secondary bt-btn--sm"
          data-testid="logs-show"
          onClick={() => void app.recentLogs().then(setLines)}
        >
          {lines ? 'โหลดใหม่' : 'แสดงรายการล่าสุด'}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          data-testid="logs-open"
          onClick={() => void app.openLogsFolder()}
        >
          เปิดโฟลเดอร์ Log
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          data-testid="logs-export"
          onClick={() => void app.exportLogs().then(setExported)}
        >
          Export Log สำหรับฝ่ายสนับสนุน…
        </button>
      </div>
      {exported === true && (
        <p className="bt-alert bt-alert--success" role="status" data-testid="logs-exported">
          บันทึกไฟล์ Log แล้ว
        </p>
      )}
      {lines && (
        <pre className="app-settings__logs" data-testid="logs-lines" tabIndex={0}>
          {lines.length ? lines.join('\n') : 'ยังไม่มีบันทึก'}
        </pre>
      )}
    </section>
  );
}
