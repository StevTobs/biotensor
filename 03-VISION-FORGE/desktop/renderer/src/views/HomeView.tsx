/**
 * Home Dashboard (BT-04.01.03).
 * Shows only real information: licence and engine state, what the licence includes, and the pipeline.
 * Create Project (BT-04.01.04), Open Project (BT-04.01.05) and Recent Projects (BT-04.01.06) work here.
 * Background jobs belong to a later step (BT-04.01.13): its place is marked with that step, never with sample
 * data.
 */
import { useState } from 'react';
import type { AppInfo, ForgeError, OpenProjectInfo, ProjectSummary } from '../../../shared/ipc';
import { CAPABILITY_GROUPS, hasLockedCapabilities, workflowNodesText } from '../license/capabilities';
import { can, type LicenseContextValue } from '../license/LicenseContext';
import {
  LINKS,
  daysUntil,
  editionLabel,
  formatDate,
  formatDateTime,
  stateMessage,
} from '../license/messages';
import { CreateProjectDialog } from '../project/CreateProjectDialog';
import { AiEngineSetup } from './AiEngineSetup';
import { openErrorMessage, readOnlyMessage, taskLabel } from '../project/project';
import { useOptionalProject, type ProjectContextValue } from '../project/ProjectContext';
import { ROUTES, hrefFor, type RouteId } from '../routes';
import { percent, useJob, workErrorMessage } from '../work/work';

/** Pages that work end to end today (image classification); the others still show their step code. */
const READY_STEPS: ReadonlySet<RouteId> = new Set<RouteId>([
  'dataset',
  'annotation',
  'training',
  'evaluation',
  'export',
]);
const PIPELINE: readonly RouteId[] = [
  'dataset',
  'annotation',
  'training',
  'evaluation',
  'workflow',
  'export',
];
const EXPIRY_WARNING_DAYS = 14;

function openLink(url: string): void {
  void window.forge?.shell.openExternal(url);
}

export function HomeView({ license, info }: { license: LicenseContextValue | null; info: AppInfo | null }) {
  const status = license?.status ?? null;
  const readOnly = status?.read_only === true;
  const project = useOptionalProject();
  const canCreate = status?.usable === true && window.forge?.project !== undefined;
  // D-03: an expired licence can still open Projects, read-only
  const canOpen = (status?.usable === true || readOnly) && project !== null && !project.busy;
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<ProjectSummary | null>(null);
  const current = project?.current ?? null;

  return (
    <div className="home" data-testid="home-dashboard">
      <section className="home__start bt-card" aria-labelledby="home-start-title">
        <h2 id="home-start-title" className="bt-h3">
          เริ่มงาน
        </h2>
        <p className="bt-caption">
          {readOnly
            ? 'สิทธิ์ใช้งานหมดอายุ: เปิด Project เดิมได้แบบอ่านอย่างเดียว สร้าง Project ใหม่ไม่ได้'
            : 'สร้าง Project ใหม่เพื่อเริ่มจาก Dataset หรือเปิด Project ที่มีอยู่'}
        </p>
        <div className="home__actions">
          <button
            type="button"
            className="bt-btn bt-btn--primary"
            disabled={!canCreate}
            data-testid="home-create-project"
            onClick={() => {
              setCreating(true);
            }}
          >
            สร้าง Project ใหม่
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--secondary"
            disabled={!canOpen}
            data-testid="home-open-project"
            onClick={() => {
              setCreated(null);
              void project?.chooseAndOpen();
            }}
          >
            {project?.busy ? 'กำลังเปิด…' : 'เปิด Project'}
          </button>
          <ImportProjectButton disabled={!canCreate} onImported={(p) => void project?.open(p)} />
        </div>

        {project?.error && (
          <div className="bt-alert bt-alert--danger" role="alert" data-testid="home-project-error">
            <span aria-hidden="true">!</span>
            <div>
              {created && (
                <div>
                  สร้าง Project <strong>{created.name}</strong> แล้วที่{' '}
                  <span className="bt-mono">{created.path}</span> แต่เปิดไม่สำเร็จ
                </div>
              )}
              {openErrorMessage(project.error)}
            </div>
          </div>
        )}

        {current && (
          <OpenProjectCard project={current} onClose={() => void project?.close()} busy={project?.busy} />
        )}

        {creating && (
          <CreateProjectDialog
            open={creating}
            status={status}
            onClose={() => {
              setCreating(false);
            }}
            onCreated={(summary) => {
              setCreating(false);
              setCreated(summary);
              void project?.open(summary.path); // a new Project opens straight away
            }}
          />
        )}
      </section>

      <section className="home__recent bt-card" aria-labelledby="home-recent-title">
        <h2 id="home-recent-title" className="bt-h3">
          Project ล่าสุด
        </h2>
        <RecentList project={project} canOpen={canOpen} />
      </section>

      <section className="home__pipeline bt-card" aria-labelledby="home-pipeline-title">
        <h2 id="home-pipeline-title" className="bt-h3">
          ขั้นตอนการทำงาน
        </h2>
        <ol className="home__steps" aria-label="ขั้นตอนการทำงาน">
          {PIPELINE.map((id, i) => {
            const route = ROUTES.find((r) => r.id === id);
            if (!route) return null;
            return (
              <li key={id} className="home__step">
                <a href={hrefFor(id)} className="home__step-link">
                  <span className="home__step-no bt-num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="home__step-main">
                    <strong>{route.label}</strong>
                    <span className="bt-caption">{route.description}</span>
                  </span>
                  {READY_STEPS.has(id) ? (
                    <span className="bt-badge bt-badge--success">พร้อมใช้ · Classification</span>
                  ) : (
                    <span className="bt-badge bt-badge--neutral">ยังไม่พร้อม · {route.step}</span>
                  )}
                </a>
              </li>
            );
          })}
        </ol>
      </section>

      <section
        className="home__license bt-card"
        aria-labelledby="home-license-title"
        data-testid="home-license"
      >
        <h2 id="home-license-title" className="bt-h3">
          สิทธิ์ของคุณ
        </h2>
        {status ? <LicenseSummary license={license} /> : <p className="bt-caption">ยังไม่ได้ตรวจสอบสิทธิ์ใช้งาน</p>}
        <div className="home__caps">
          {CAPABILITY_GROUPS.map((g) => (
            <div key={g.title} className="home__cap-group">
              <h3 className="bt-overline">{g.title}</h3>
              <ul className="home__cap-list">
                {g.items.map((item) => {
                  const included = can(status, item.key);
                  return (
                    <li key={item.key} data-included={included} data-key={item.key}>
                      <span aria-hidden="true">{included ? '✓' : '–'}</span> {item.label}
                      <span className="visually-hidden">{included ? ' (มีในสิทธิ์)' : ' (ไม่มีในสิทธิ์)'}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          <div className="home__cap-group">
            <h3 className="bt-overline">Workflow</h3>
            <p data-testid="home-workflow-nodes">{workflowNodesText(status)}</p>
          </div>
        </div>
        {hasLockedCapabilities(status) && (
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => {
              openLink(LINKS.contactSales);
            }}
          >
            ต้องการความสามารถเพิ่ม · ติดต่อฝ่ายขาย
          </button>
        )}
      </section>

      <section className="home__system bt-card" aria-labelledby="home-system-title">
        <h2 id="home-system-title" className="bt-h3">
          สถานะระบบ
        </h2>
        <dl className="home__facts">
          <dt>Engine Host</dt>
          <dd data-testid="home-engine">
            {license?.engineError ? 'ไม่ตอบสนอง' : status ? 'เชื่อมต่อแล้ว' : 'ยังไม่เชื่อมต่อ'}
          </dd>
          <dt>AI Engine (Train / Export)</dt>
          <dd data-testid="home-ai">{status && !license?.engineError ? <AiEngineSetup /> : '-'}</dd>
          <dt>ความพร้อมของเครื่อง</dt>
          <dd>
            <a href={hrefFor('hardware')}>ตรวจ Hardware</a>{' '}
            <span className="bt-badge bt-badge--neutral">BT-04.02</span>
          </dd>
          <dt>งานที่กำลังทำ</dt>
          <dd data-testid="home-jobs">ดูที่ &quot;งานเบื้องหลัง&quot; ในแถบสถานะด้านล่าง</dd>
          <dt>รุ่นโปรแกรม</dt>
          <dd className="bt-num">{info ? `v${info.version}` : '-'}</dd>
        </dl>
      </section>
    </div>
  );
}

function LicenseSummary({ license }: { license: LicenseContextValue | null }) {
  const status = license?.status;
  if (!status) return null;
  const msg = stateMessage(status);
  const days = daysUntil(status.license_expires_at, new Date());
  const soon = days !== null && days <= EXPIRY_WARNING_DAYS && status.usable;
  return (
    <div className="home__license-summary">
      <p>
        <strong>Vision Forge {editionLabel(status.edition)}</strong> ·{' '}
        <span data-testid="home-license-state">{msg.short}</span>
      </p>
      <p className="bt-caption" data-testid="home-license-expiry">
        {status.license_expires_at
          ? `License หมดอายุ ${formatDate(status.license_expires_at)}${days !== null && status.usable ? ` (อีก ${String(days)} วัน)` : ''}`
          : 'License ไม่มีวันหมดอายุ'}
        {status.expires_at ? ` · ใช้งานออฟไลน์ได้ถึง ${formatDate(status.expires_at)}` : ''}
      </p>
      {soon && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-expiry-warning">
          <span aria-hidden="true">!</span>
          <div>สิทธิ์ใช้งานจะหมดอายุในอีก {days} วัน ต่ออายุหรือติดต่อฝ่ายขายเพื่อใช้งานต่อโดยไม่สะดุด</div>
        </div>
      )}
    </div>
  );
}

function OpenProjectCard({
  project,
  onClose,
  busy,
}: {
  project: OpenProjectInfo;
  onClose: () => void;
  busy: boolean | undefined;
}) {
  return (
    <div className="home__project" data-testid="home-project-open">
      <p className="bt-overline">Project ที่เปิดอยู่</p>
      <p>
        <strong data-testid="home-project-name">{project.name}</strong> · {taskLabel(project.task)}
      </p>
      <p className="bt-caption bt-mono" data-testid="home-project-path">
        {project.path}
      </p>
      {project.read_only && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-project-read-only">
          <span aria-hidden="true">!</span>
          <div>{readOnlyMessage(project.read_only_reason)}</div>
        </div>
      )}
      {project.recovered && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-project-recovered">
          <span aria-hidden="true">!</span>
          <div>
            โปรแกรมปิดไม่ปกติครั้งก่อน ข้อมูลที่บันทึกแล้วอยู่ครบ
            {project.recovered.interrupted_runs > 0 &&
              ` · การ Train ที่ค้าง ${String(project.recovered.interrupted_runs)} รอบถูกบันทึกว่าถูกขัดจังหวะ (เริ่มใหม่ได้)`}
            {project.recovered.temp_files > 0 &&
              ` · ลบไฟล์ที่เขียนไม่เสร็จ ${String(project.recovered.temp_files)} ไฟล์`}
          </div>
        </div>
      )}
      {!project.read_only && !project.task_included && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-project-task-locked">
          <span aria-hidden="true">!</span>
          <div>สิทธิ์ใช้งานของคุณไม่รวมงาน {taskLabel(project.task)}: เปิดและจัดการข้อมูลได้ แต่ Train ไม่ได้</div>
        </div>
      )}
      <div className="home__actions">
        <a className="bt-btn bt-btn--secondary bt-btn--sm" href={hrefFor('dataset')}>
          ไปที่ Dataset
        </a>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          disabled={busy}
          data-testid="home-close-project"
          onClick={onClose}
        >
          ปิด Project
        </button>
      </div>
    </div>
  );
}

function RecentList({ project, canOpen }: { project: ProjectContextValue | null; canOpen: boolean }) {
  const items = project?.recent ?? null;
  if (!items || items.length === 0)
    return (
      <div className="bt-empty home__empty" data-testid="home-recent-empty">
        <p>ยังไม่มี Project ที่เคยเปิดบนเครื่องนี้</p>
        <p className="bt-caption">Project ที่สร้างหรือเปิดจะแสดงที่นี่</p>
      </div>
    );
  return (
    <ul className="home__recent-list" aria-label="Project ล่าสุด" data-testid="home-recent-list">
      {items.map((p) => (
        <li key={p.path} className="home__recent-item" data-available={p.available} data-open={p.is_open}>
          <div className="home__recent-main">
            <strong>{p.name}</strong>
            <span className="bt-caption">
              {taskLabel(p.task)} · เปิดล่าสุด {formatDateTime(p.opened_at)}
            </span>
            <span className="bt-caption bt-mono home__recent-path">{p.path}</span>
          </div>
          <div className="home__recent-actions">
            {p.is_open ? (
              <span className="bt-badge bt-badge--success">เปิดอยู่</span>
            ) : p.available ? (
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                disabled={!canOpen}
                aria-label={`เปิด ${p.name}`}
                onClick={() => void project?.open(p.path)}
              >
                เปิด
              </button>
            ) : (
              <>
                <span className="bt-badge bt-badge--warning">ไม่พบโฟลเดอร์</span>
                <button
                  type="button"
                  className="bt-btn bt-btn--ghost bt-btn--sm"
                  aria-label={`ลบ ${p.name} ออกจากรายการ`}
                  onClick={() => void project?.forgetRecent(p.path)}
                >
                  ลบออกจากรายการ
                </button>
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** BT-04.01.09: a project file (.zip from Backup / Export) becomes a new Project, then opens. */
function ImportProjectButton({
  disabled,
  onImported,
}: {
  disabled: boolean;
  onImported: (path: string) => void;
}) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [starting, setStarting] = useState(false);
  const job = useJob<{ path: string; name: string }>(jobId, (j) => {
    if (j.status !== 'completed') return;
    void window.forge?.project.importedPath(j.id).then((res) => {
      if (res.ok) onImported(res.value);
      else setError(res.error);
    });
  });
  const running = starting || job?.status === 'running';
  const start = async () => {
    setStarting(true);
    setError(null);
    const res = await window.forge?.project.importProject();
    setStarting(false);
    if (!res) return;
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };
  const failure = error ?? (job?.status === 'failed' ? job.error : null);
  return (
    <>
      <button
        type="button"
        className="bt-btn bt-btn--ghost"
        disabled={disabled || running}
        data-testid="home-import-project"
        onClick={() => void start()}
      >
        {running ? `กำลังนำเข้า… ${job ? percent(job.progress, 0) : ''}` : 'นำเข้า Project (.zip)'}
      </button>
      {failure && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="home-import-error">
          {workErrorMessage(failure)}
        </div>
      )}
    </>
  );
}
