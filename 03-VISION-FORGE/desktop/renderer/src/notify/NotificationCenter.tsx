import { useEffect, useRef, useState } from 'react';
import type { JobSummary, LicenseStatus } from '../../../shared/ipc';
import { stateMessage } from '../license/messages';
import { JOB_KIND_LABEL, onJobList } from '../shell/JobsPanel';
import { workErrorMessage } from '../work/work';
import { clearNotices, dismiss, forgetKey, markAllRead, notify, useNotices } from './notifications';

const TOAST_MS = 6000;

const DONE_HINT: Partial<Record<JobSummary['kind'], string>> = {
  train: 'ดูผลได้ที่หน้า Evaluation',
  export: 'ไฟล์โมเดลอยู่ในหน้า Export',
  import: 'ดูรูปที่นำเข้าได้ที่หน้า Dataset',
  backup: 'ไฟล์สำรองอยู่ในโฟลเดอร์ที่เลือกไว้',
  ai_install: 'พร้อม Train, Export และทดสอบโมเดลแล้ว',
};

/** Turns finished background jobs into notices: only jobs that end after this window opened. */
export function useJobNotices(): void {
  useEffect(() => {
    const since = Date.now() / 1000 - 1;
    const told = new Set<string>();
    return onJobList((jobs) => {
      for (const j of jobs) {
        if (j.status === 'running' || told.has(j.id)) continue;
        if (!j.finished_at || j.finished_at < since) continue;
        told.add(j.id);
        const what = JOB_KIND_LABEL[j.kind];
        if (j.status === 'completed')
          notify({ level: 'success', title: `${what} เสร็จแล้ว`, body: DONE_HINT[j.kind] });
        else if (j.status === 'failed')
          notify({
            level: 'danger',
            title: `${what} ไม่สำเร็จ`,
            body: j.error ? workErrorMessage(j.error) : '',
          });
        else notify({ level: 'info', title: `ยกเลิก${what}แล้ว` });
      }
    });
  }, []);
}

/** One notice per licence state that needs attention; it can come back after the state returns to normal. */
export function useLicenseNotices(status: LicenseStatus | null): void {
  const msg = status ? stateMessage(status) : null;
  const key =
    status && msg && (msg.tone === 'warning' || msg.tone === 'danger') ? `license:${msg.short}` : null;
  useEffect(() => {
    if (!status || !msg) return;
    if (key)
      notify({ level: msg.tone === 'danger' ? 'danger' : 'warning', title: msg.title, body: msg.body, key });
    else forgetKey('license:');
    // msg is derived from status; key captures what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

const time = (d: Date): string => d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });

export function NotificationCenter({ license }: { license: LicenseStatus | null }) {
  useJobNotices();
  useLicenseNotices(license);
  const notices = useNotices();
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(0);
  const [firstId] = useState(() => notices[0]?.id ?? 0);
  const ref = useRef<HTMLDivElement>(null);
  const newest = notices[0];
  const toast = !open && newest && !newest.read && newest.id > firstId && newest.id > hidden ? newest : null;

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => {
      setHidden(toast.id);
    }, TOAST_MS);
    return () => {
      clearTimeout(t);
    };
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    markAllRead();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, notices]);

  const unread = notices.filter((n) => !n.read).length;
  return (
    <div className="notices" ref={ref}>
      <button
        type="button"
        className="jobs__toggle"
        data-testid="status-notices"
        aria-expanded={open}
        aria-controls="notices-panel"
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <span className="shell__dot" data-state={unread ? 'warn' : 'off'} aria-hidden="true" />
        การแจ้งเตือน{unread ? ` (${String(unread)})` : ''}
      </button>
      {open && (
        <section
          id="notices-panel"
          className="jobs__panel notices__panel"
          data-testid="notices-panel"
          aria-label="การแจ้งเตือน"
        >
          <div className="jobs__row">
            <h2 className="jobs__title">การแจ้งเตือน</h2>
            {notices.length > 0 && (
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm notices__clear"
                data-testid="notices-clear"
                onClick={clearNotices}
              >
                ล้างทั้งหมด
              </button>
            )}
          </div>
          {notices.length === 0 ? (
            <p className="jobs__empty" data-testid="notices-empty">
              ยังไม่มีการแจ้งเตือน
            </p>
          ) : (
            <ul className="jobs__list">
              {notices.map((n) => (
                <li
                  key={n.id}
                  className="jobs__item notices__item"
                  data-testid="notices-item"
                  data-level={n.level}
                >
                  <div className="jobs__row">
                    <strong>{n.title}</strong>
                    <span className="jobs__time bt-num">{time(n.at)}</span>
                    <button
                      type="button"
                      className="bt-btn bt-btn--ghost bt-btn--sm"
                      aria-label={`ลบการแจ้งเตือน ${n.title}`}
                      data-testid="notices-dismiss"
                      onClick={() => {
                        dismiss(n.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                  {n.body && <p className="notices__body">{n.body}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {toast && (
        <div className="notices__toast" role="status" data-testid="notices-toast" data-level={toast.level}>
          <strong>{toast.title}</strong>
          {toast.body && <span>{toast.body}</span>}
        </div>
      )}
    </div>
  );
}
