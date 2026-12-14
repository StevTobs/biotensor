import { useEffect, useRef, useState } from 'react';
import type { JobSummary } from '../../../shared/ipc';
import { call, percent, workErrorMessage } from '../work/work';

/**
 * BT-04.01.13 Background Job Manager: every job the engine host is running or has just finished (import,
 * training, export, test, backup, project import), with progress and a cancel button. The list lives in the
 * host (it outlives page changes); this only polls it. Nothing here leaves the machine.
 */
export const JOB_KIND_LABEL: Record<JobSummary['kind'], string> = {
  import: 'นำเข้ารูปภาพ',
  train: 'Train โมเดล',
  export: 'Export โมเดล',
  predict: 'ทดสอบโมเดล',
  backup: 'สำรองข้อมูล',
  project_import: 'นำเข้า Project',
  ai_install: 'ติดตั้ง AI Engine',
};

export const JOB_STATUS_LABEL: Record<JobSummary['status'], string> = {
  running: 'กำลังทำ',
  completed: 'เสร็จแล้ว',
  failed: 'ไม่สำเร็จ',
  cancelled: 'ยกเลิกแล้ว',
};

const BUSY_POLL_MS = 1000;
const IDLE_POLL_MS = 4000;

type Listener = (jobs: JobSummary[]) => void;
const listeners = new Set<Listener>();

/** Latest job list from the host, polled faster while something runs. Null until the first answer. */
export function useJobList(): JobSummary[] | null {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  useEffect(() => {
    if (!window.forge?.work) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      const res = await call('job.list', {});
      if (stopped) return;
      let busy = false;
      if (res.ok) {
        setJobs(res.value.jobs);
        for (const l of listeners) l(res.value.jobs);
        busy = res.value.jobs.some((j) => j.status === 'running');
      }
      timer = setTimeout(() => void poll(), busy ? BUSY_POLL_MS : IDLE_POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return jobs;
}

/** Lets other parts (the Notification Center) see each fresh list without polling again. */
export function onJobList(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const time = (s: number | null | undefined): string =>
  s ? new Date(s * 1000).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';

export function JobsButton() {
  const jobs = useJobList();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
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
  }, [open]);
  if (!jobs) return null;
  const running = jobs.filter((j) => j.status === 'running').length;
  return (
    <div className="jobs" ref={ref}>
      <button
        type="button"
        className="jobs__toggle"
        data-testid="status-jobs"
        aria-expanded={open}
        aria-controls="jobs-panel"
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <span className="shell__dot" data-state={running ? 'warn' : 'off'} aria-hidden="true" />
        งานเบื้องหลัง: {running ? `${String(running)} งานกำลังทำ` : 'ไม่มีงานที่กำลังทำ'}
      </button>
      {open && <JobsPanel jobs={jobs} />}
    </div>
  );
}

export function JobsPanel({ jobs }: { jobs: JobSummary[] }) {
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const cancel = async (id: string) => {
    setCancelling((s) => new Set(s).add(id));
    await call('job.cancel', { id });
  };
  return (
    <section id="jobs-panel" className="jobs__panel" data-testid="jobs-panel" aria-label="งานเบื้องหลัง">
      <h2 className="jobs__title">งานเบื้องหลัง</h2>
      {jobs.length === 0 ? (
        <p className="jobs__empty" data-testid="jobs-empty">
          ยังไม่มีงานในรอบการใช้งานนี้
        </p>
      ) : (
        <ul className="jobs__list">
          {jobs.map((j) => (
            <li key={j.id} className="jobs__item" data-testid="jobs-item" data-status={j.status}>
              <div className="jobs__row">
                <strong>{JOB_KIND_LABEL[j.kind]}</strong>
                <span className="jobs__status">{JOB_STATUS_LABEL[j.status]}</span>
                <span className="jobs__time bt-num">{time(j.started_at)}</span>
              </div>
              {j.status === 'running' && (
                <div className="jobs__row">
                  <progress value={j.progress} max={1} aria-label={`ความคืบหน้า ${JOB_KIND_LABEL[j.kind]}`} />
                  <span className="bt-num">{percent(j.progress, 0)}</span>
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost bt-btn--sm"
                    data-testid="jobs-cancel"
                    disabled={cancelling.has(j.id)}
                    onClick={() => void cancel(j.id)}
                  >
                    {cancelling.has(j.id) ? 'กำลังยกเลิก…' : 'ยกเลิก'}
                  </button>
                </div>
              )}
              {j.status === 'failed' && j.error && (
                <p className="jobs__error" role="alert">
                  {workErrorMessage(j.error)}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
