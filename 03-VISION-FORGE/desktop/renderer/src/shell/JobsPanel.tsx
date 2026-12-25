import { useEffect, useRef, useState } from 'react';
import type { JobSummary } from '../../../shared/ipc';
import { call, percent, workErrorMessage } from '../work/work';
import { locale, t, useT } from '../i18n';
import { can, useOptionalLicense } from '../license/LicenseContext';

/** Task 3: the full job list (history included) is this licence feature; the engine host refuses it otherwise. */
export const JOB_MANAGER_FEATURE = 'forge.app.background_jobs';
/** Licence refusals of the host (BT-ENG-2006 not in the licence, 2007 licence cannot be used now). */
const LICENCE_REFUSED = new Set(['BT-ENG-2006', 'BT-ENG-2007']);

/**
 * BT-04.01.13 Background Job Manager: every job the engine host is running or has just finished (import,
 * training, export, test, backup, project import), with progress and a cancel button. The list lives in the
 * host (it outlives page changes); this only polls it. Nothing here leaves the machine.
 */
/** Getters, so the label follows the current language each time it is read. */
export const JOB_KIND_LABEL: Readonly<Record<JobSummary['kind'], string>> = {
  get speed() {
    return t('วัดความเร็วโมเดล', 'Model speed test');
  },
  get predict_video() {
    return t('ทดสอบโมเดลกับวิดีโอ', 'Model video test');
  },
  get workflow() {
    return t('รัน Workflow', 'Workflow run');
  },
  get workflow_preview() {
    return t('ทดลอง Workflow', 'Workflow preview');
  },
  get autolabel() {
    return t('Auto Label', 'Auto Label');
  },
  get weights() {
    return t('ดาวน์โหลดน้ำหนักตั้งต้น', 'Pretrained weights download');
  },
  get import() {
    return t('นำเข้ารูปภาพ', 'Image import');
  },
  get train() {
    return t('Train โมเดล', 'Training');
  },
  get export() {
    return t('Export โมเดล', 'Model Export');
  },
  get package() {
    return t('สร้างแพ็กเกจ Vision Runtime', 'Vision Runtime package');
  },
  get predict() {
    return t('ทดสอบโมเดล', 'Model test');
  },
  get backup() {
    return t('สำรองข้อมูล', 'Backup');
  },
  get project_import() {
    return t('นำเข้า Project', 'Project import');
  },
  get ai_install() {
    return t('ติดตั้ง AI Engine', 'AI Engine installation');
  },
  get ai_engine_update() {
    return t('อัปเดต AI Engine', 'AI Engine update');
  },
  get benchmark() {
    return t('ทดสอบความเร็วเครื่อง', 'Hardware benchmark');
  },
  get quality() {
    return t('ตรวจคุณภาพรูป', 'Image quality check');
  },
  get dataset_export() {
    return t('Export Dataset', 'Dataset export');
  },
};

export const JOB_STATUS_LABEL: Readonly<Record<JobSummary['status'], string>> = {
  get running() {
    return t('กำลังทำ', 'Running');
  },
  get completed() {
    return t('เสร็จแล้ว', 'Completed');
  },
  get failed() {
    return t('ไม่สำเร็จ', 'Failed');
  },
  get cancelled() {
    return t('ยกเลิกแล้ว', 'Canceled');
  },
};

const BUSY_POLL_MS = 1000;
const IDLE_POLL_MS = 4000;

type Listener = (jobs: JobSummary[]) => void;
const listeners = new Set<Listener>();

/**
 * Latest job list from the host, polled faster while something runs. Null until the first answer. Without the
 * Background Job Manager (`manager` false, or the host refusing it) only running jobs are asked for: those stay
 * open to every edition so a page can follow its own work.
 */
export function useJobList(manager = true): JobSummary[] | null {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  useEffect(() => {
    if (!window.forge?.work) return;
    let stopped = false;
    let full = manager;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      let res = await call('job.list', full ? {} : { active: true });
      if (!res.ok && full && LICENCE_REFUSED.has(res.error.code)) {
        full = false;
        res = await call('job.list', { active: true });
      }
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
  }, [manager]);
  return jobs;
}

/** Lets other parts (the Notification Center) see each fresh list without polling again. */
export function onJobList(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The start time; with the date when it was not today (B-09: jobs from before a restart are listed too). */
const time = (s: number | null | undefined): string => {
  if (!s) return '';
  const d = new Date(s * 1000);
  const clock = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? clock
    : `${d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })} ${clock}`;
};

/** The Project folder name of a job (B-09), '' for app jobs. */
const projectName = (path: string | undefined): string => (path ? (path.split(/[\\/]/).pop() ?? '') : '');

export function JobsButton() {
  const license = useOptionalLicense();
  // Outside the licence provider (isolated tests) the full list is asked for: the engine host decides either way.
  const manager = license ? can(license.status, JOB_MANAGER_FEATURE) : true;
  const jobs = useJobList(manager);
  const tr = useT();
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
        {tr('งานเบื้องหลัง', 'Background jobs')}:{' '}
        {running
          ? tr(`${String(running)} งานกำลังทำ`, `${String(running)} running`)
          : tr('ไม่มีงานที่กำลังทำ', 'none running')}
      </button>
      {open && <JobsPanel jobs={jobs} manager={manager} />}
    </div>
  );
}

export function JobsPanel({ jobs, manager = true }: { jobs: JobSummary[]; manager?: boolean }) {
  const tr = useT();
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const cancel = async (id: string) => {
    setCancelling((s) => new Set(s).add(id));
    await call('job.cancel', { id });
  };
  return (
    <section
      id="jobs-panel"
      className="jobs__panel"
      data-testid="jobs-panel"
      aria-label={tr('งานเบื้องหลัง', 'Background jobs')}
    >
      <h2 className="jobs__title">{tr('งานเบื้องหลัง', 'Background jobs')}</h2>
      {!manager && (
        <p className="jobs__empty bt-caption" data-testid="jobs-locked">
          {tr(
            'แสดงเฉพาะงานที่กำลังทำ ประวัติงานและ Background Job Manager มีใน Professional ขึ้นไป',
            'Only running jobs are shown. Job history and the Background Job Manager come with Professional and up.',
          )}
        </p>
      )}
      {jobs.length === 0 ? (
        manager && (
          <p className="jobs__empty" data-testid="jobs-empty">
            {tr('ยังไม่มีงาน', 'No jobs yet')}
          </p>
        )
      ) : (
        <ul className="jobs__list">
          {jobs.map((j) => (
            <li key={j.id} className="jobs__item" data-testid="jobs-item" data-status={j.status}>
              <div className="jobs__row">
                <strong>{JOB_KIND_LABEL[j.kind]}</strong>
                <span className="jobs__status">{JOB_STATUS_LABEL[j.status]}</span>
                <span className="jobs__time bt-num">{time(j.started_at)}</span>
              </div>
              {projectName(j.project) && (
                <div className="jobs__row bt-caption" data-testid="jobs-project">
                  {projectName(j.project)}
                </div>
              )}
              {j.status === 'running' && (
                <div className="jobs__row">
                  <progress
                    value={j.progress}
                    max={1}
                    aria-label={tr(
                      `ความคืบหน้า ${JOB_KIND_LABEL[j.kind]}`,
                      `${JOB_KIND_LABEL[j.kind]} progress`,
                    )}
                  />
                  <span className="bt-num">{percent(j.progress, 0)}</span>
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost bt-btn--sm"
                    data-testid="jobs-cancel"
                    disabled={cancelling.has(j.id)}
                    onClick={() => void cancel(j.id)}
                  >
                    {cancelling.has(j.id) ? tr('กำลังยกเลิก…', 'Canceling…') : tr('ยกเลิก', 'Cancel')}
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
