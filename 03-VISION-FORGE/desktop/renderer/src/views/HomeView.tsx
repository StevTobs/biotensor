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
import { UpdateStatus } from './UpdateStatus';
import { openErrorMessage, readOnlyMessage, taskLabel } from '../project/project';
import { useOptionalProject, type ProjectContextValue } from '../project/ProjectContext';
import { ROUTES, hrefFor, routeDescription, routeLabel, type RouteId } from '../routes';
import { useLang, useT } from '../i18n';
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
  const tr = useT();
  const lang = useLang();

  return (
    <div className="home" data-testid="home-dashboard">
      <section className="home__start bt-card" aria-labelledby="home-start-title">
        <h2 id="home-start-title" className="bt-h3">
          {tr('เริ่มงาน', 'Get started')}
        </h2>
        <p className="bt-caption">
          {readOnly
            ? tr(
                'สิทธิ์ใช้งานหมดอายุ: เปิด Project เดิมได้แบบอ่านอย่างเดียว สร้าง Project ใหม่ไม่ได้',
                'License expired: existing Projects open read-only and new Projects cannot be created',
              )
            : tr(
                'สร้าง Project ใหม่เพื่อเริ่มจาก Dataset หรือเปิด Project ที่มีอยู่',
                'Create a new Project to start from a Dataset, or open an existing Project',
              )}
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
            {tr('สร้าง Project ใหม่', 'New Project')}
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
            {project?.busy ? tr('กำลังเปิด…', 'Opening…') : tr('เปิด Project', 'Open Project')}
          </button>
          <ImportProjectButton disabled={!canCreate} onImported={(p) => void project?.open(p)} />
        </div>

        {project?.error && (
          <div className="bt-alert bt-alert--danger" role="alert" data-testid="home-project-error">
            <span aria-hidden="true">!</span>
            <div>
              {created && (
                <div>
                  {tr('สร้าง Project', 'Created Project')} <strong>{created.name}</strong> {tr('แล้วที่', 'at')}{' '}
                  <span className="bt-mono">{created.path}</span>{' '}
                  {tr('แต่เปิดไม่สำเร็จ', 'but could not open it')}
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
          {tr('Project ล่าสุด', 'Recent Projects')}
        </h2>
        <RecentList project={project} canOpen={canOpen} />
      </section>

      <section className="home__pipeline bt-card" aria-labelledby="home-pipeline-title">
        <h2 id="home-pipeline-title" className="bt-h3">
          {tr('ขั้นตอนการทำงาน', 'Workflow steps')}
        </h2>
        <ol className="home__steps" aria-label={tr('ขั้นตอนการทำงาน', 'Workflow steps')}>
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
                    <strong>{routeLabel(route, lang)}</strong>
                    <span className="bt-caption">{routeDescription(route, lang)}</span>
                  </span>
                  {READY_STEPS.has(id) ? (
                    <span className="bt-badge bt-badge--success">
                      {tr('พร้อมใช้', 'Ready')} · Classification
                    </span>
                  ) : (
                    <span className="bt-badge bt-badge--neutral">
                      {tr('ยังไม่พร้อม', 'Not ready')} · {route.step}
                    </span>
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
          {tr('สิทธิ์ของคุณ', 'Your License')}
        </h2>
        {status ? (
          <LicenseSummary license={license} />
        ) : (
          <p className="bt-caption">{tr('ยังไม่ได้ตรวจสอบสิทธิ์ใช้งาน', 'License not checked yet')}</p>
        )}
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
                      <span className="visually-hidden">
                        {included ? tr(' (มีในสิทธิ์)', ' (included)') : tr(' (ไม่มีในสิทธิ์)', ' (not included)')}
                      </span>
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
            {tr('ต้องการความสามารถเพิ่ม · ติดต่อฝ่ายขาย', 'Need more features · Contact Sales')}
          </button>
        )}
      </section>

      <section className="home__system bt-card" aria-labelledby="home-system-title">
        <h2 id="home-system-title" className="bt-h3">
          {tr('สถานะระบบ', 'System status')}
        </h2>
        <dl className="home__facts">
          <dt>Engine Host</dt>
          <dd data-testid="home-engine">
            {license?.engineError
              ? tr('ไม่ตอบสนอง', 'Not responding')
              : status
                ? tr('เชื่อมต่อแล้ว', 'Connected')
                : tr('ยังไม่เชื่อมต่อ', 'Not connected')}
          </dd>
          <dt>AI Engine (Train / Export)</dt>
          <dd data-testid="home-ai">{status && !license?.engineError ? <AiEngineSetup /> : '-'}</dd>
          <dt>{tr('ความพร้อมของเครื่อง', 'Machine readiness')}</dt>
          <dd>
            <a href={hrefFor('hardware')}>{tr('ตรวจ Hardware', 'Check Hardware')}</a>{' '}
            <span className="bt-badge bt-badge--neutral">BT-04.02</span>
          </dd>
          <dt>{tr('งานที่กำลังทำ', 'Running jobs')}</dt>
          <dd data-testid="home-jobs">
            {tr('ดูที่ "งานเบื้องหลัง" ในแถบสถานะด้านล่าง', 'See "Background jobs" in the status bar below')}
          </dd>
          <dt>{tr('รุ่นโปรแกรม', 'App version')}</dt>
          <dd className="bt-num">{info ? `v${info.version}` : '-'}</dd>
          <dt>{tr('อัปเดต', 'Updates')}</dt>
          <dd data-testid="home-update">
            {status?.configured && !license?.engineError ? <UpdateStatus /> : '-'}
          </dd>
        </dl>
      </section>
    </div>
  );
}

function LicenseSummary({ license }: { license: LicenseContextValue | null }) {
  const status = license?.status;
  const tr = useT();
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
          ? tr(
              `License หมดอายุ ${formatDate(status.license_expires_at)}${days !== null && status.usable ? ` (อีก ${String(days)} วัน)` : ''}`,
              `License expires ${formatDate(status.license_expires_at)}${days !== null && status.usable ? ` (${String(days)} days left)` : ''}`,
            )
          : tr('License ไม่มีวันหมดอายุ', 'License does not expire')}
        {status.expires_at
          ? tr(
              ` · ใช้งานออฟไลน์ได้ถึง ${formatDate(status.expires_at)}`,
              ` · Offline use until ${formatDate(status.expires_at)}`,
            )
          : ''}
      </p>
      {soon && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-expiry-warning">
          <span aria-hidden="true">!</span>
          <div>
            {tr(
              `สิทธิ์ใช้งานจะหมดอายุในอีก ${String(days)} วัน ต่ออายุหรือติดต่อฝ่ายขายเพื่อใช้งานต่อโดยไม่สะดุด`,
              `Your License expires in ${String(days)} days. Renew or contact Sales to keep working without interruption.`,
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** BT-06.03.12: after going back to an older version, put the Project back to its pre-upgrade copy. */
function RollbackOffer({
  path,
  copy,
  onDone,
}: {
  path: string;
  copy: string;
  onDone: (kept: string) => void;
}) {
  const tr = useT();
  const project = useOptionalProject();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ForgeError | null>(null);
  const run = async () => {
    if (
      !window.confirm(
        tr(
          `ย้อน Project กลับเป็นสำเนาก่อนอัปเกรด (${copy})?\n\nงานที่ทำในรุ่นใหม่หลังอัปเกรดจะไม่อยู่ใน Project ที่ย้อนกลับ แต่ฐานข้อมูลปัจจุบันจะถูกเก็บไว้ในโฟลเดอร์ upgrade-backups`,
          `Put the Project back to the copy from before the upgrade (${copy})?\n\nWork done in the newer version after the upgrade will not be in the restored Project, but the current database is kept in the upgrade-backups folder.`,
        ),
      )
    )
      return;
    setBusy(true);
    setError(null);
    const bridge = window.forge?.project;
    const res = bridge ? await bridge.rollbackUpgrade() : null;
    setBusy(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDone(res.value.rolled_back?.kept ?? 'upgrade-backups');
    await project?.open(path);
  };
  return (
    <div>
      <button
        type="button"
        className="bt-btn bt-btn--secondary bt-btn--sm"
        data-testid="home-project-rollback"
        disabled={busy}
        onClick={() => void run()}
      >
        {busy
          ? tr('กำลังย้อนกลับ…', 'Rolling back…')
          : tr('ย้อนกลับเป็นสำเนาก่อนอัปเกรด', 'Go back to the pre-upgrade copy')}
      </button>
      {error && (
        <p className="bt-alert bt-alert--danger" role="alert" data-testid="home-project-rollback-error">
          {openErrorMessage(error)}
        </p>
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
  const tr = useT();
  const [kept, setKept] = useState<string | null>(null);
  return (
    <div className="home__project" data-testid="home-project-open">
      <p className="bt-overline">{tr('Project ที่เปิดอยู่', 'Open Project')}</p>
      <p>
        <strong data-testid="home-project-name">{project.name}</strong> · {taskLabel(project.task)}
      </p>
      <p className="bt-caption bt-mono" data-testid="home-project-path">
        {project.path}
      </p>
      {project.read_only && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-project-read-only">
          <span aria-hidden="true">!</span>
          <div>
            {readOnlyMessage(project.read_only_reason)}
            {project.read_only_reason === 'newer_schema' && project.rollback && (
              <RollbackOffer path={project.path} copy={project.rollback.file} onDone={setKept} />
            )}
          </div>
        </div>
      )}
      {kept && (
        <p className="bt-caption" data-testid="home-project-rolled-back">
          {tr(`ย้อนกลับแล้ว เก็บฐานข้อมูลเดิมไว้ที่ ${kept}`, `Rolled back. The previous database is kept in ${kept}`)}
        </p>
      )}
      {project.upgraded && (
        <div className="bt-alert bt-alert--success" role="status" data-testid="home-project-upgraded">
          <span aria-hidden="true">i</span>
          <div>
            {tr(
              `อัปเกรด Project จากรุ่นข้อมูล ${String(project.upgraded.from_version)} เป็น ${String(project.upgraded.to_version)} แล้ว สำเนาก่อนอัปเกรดอยู่ที่ ${project.upgraded.backup}`,
              `Project upgraded from data version ${String(project.upgraded.from_version)} to ${String(project.upgraded.to_version)}. A copy from before the upgrade is in ${project.upgraded.backup}`,
            )}
          </div>
        </div>
      )}
      {project.recovered && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-project-recovered">
          <span aria-hidden="true">!</span>
          <div>
            {tr(
              'โปรแกรมปิดไม่ปกติครั้งก่อน ข้อมูลที่บันทึกแล้วอยู่ครบ',
              'The app did not close normally last time. All saved data is intact.',
            )}
            {project.recovered.interrupted_runs > 0 &&
              tr(
                ` · การ Train ที่ค้าง ${String(project.recovered.interrupted_runs)} รอบถูกบันทึกว่าถูกขัดจังหวะ (เริ่มใหม่ได้)`,
                ` · ${String(project.recovered.interrupted_runs)} unfinished Training run(s) marked as interrupted (can be restarted)`,
              )}
            {project.recovered.temp_files > 0 &&
              tr(
                ` · ลบไฟล์ที่เขียนไม่เสร็จ ${String(project.recovered.temp_files)} ไฟล์`,
                ` · Removed ${String(project.recovered.temp_files)} incomplete file(s)`,
              )}
          </div>
        </div>
      )}
      {!project.read_only && !project.task_included && (
        <div className="bt-alert bt-alert--warning" role="status" data-testid="home-project-task-locked">
          <span aria-hidden="true">!</span>
          <div>
            {tr(
              `สิทธิ์ใช้งานของคุณไม่รวมงาน ${taskLabel(project.task)}: เปิดและจัดการข้อมูลได้ แต่ Train ไม่ได้`,
              `Your License does not include ${taskLabel(project.task)}: you can open and manage data, but not train`,
            )}
          </div>
        </div>
      )}
      <div className="home__actions">
        <a className="bt-btn bt-btn--secondary bt-btn--sm" href={hrefFor('dataset')}>
          {tr('ไปที่ Dataset', 'Go to Dataset')}
        </a>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          disabled={busy}
          data-testid="home-close-project"
          onClick={onClose}
        >
          {tr('ปิด Project', 'Close Project')}
        </button>
      </div>
    </div>
  );
}

function RecentList({ project, canOpen }: { project: ProjectContextValue | null; canOpen: boolean }) {
  const items = project?.recent ?? null;
  const tr = useT();
  if (!items || items.length === 0)
    return (
      <div className="bt-empty home__empty" data-testid="home-recent-empty">
        <p>{tr('ยังไม่มี Project ที่เคยเปิดบนเครื่องนี้', 'No Projects opened on this computer yet')}</p>
        <p className="bt-caption">
          {tr('Project ที่สร้างหรือเปิดจะแสดงที่นี่', 'Projects you create or open will appear here')}
        </p>
      </div>
    );
  return (
    <ul
      className="home__recent-list"
      aria-label={tr('Project ล่าสุด', 'Recent Projects')}
      data-testid="home-recent-list"
    >
      {items.map((p) => (
        <li key={p.path} className="home__recent-item" data-available={p.available} data-open={p.is_open}>
          <div className="home__recent-main">
            <strong>{p.name}</strong>
            <span className="bt-caption">
              {taskLabel(p.task)} · {tr('เปิดล่าสุด', 'Last opened')} {formatDateTime(p.opened_at)}
            </span>
            <span className="bt-caption bt-mono home__recent-path">{p.path}</span>
          </div>
          <div className="home__recent-actions">
            {p.is_open ? (
              <span className="bt-badge bt-badge--success">{tr('เปิดอยู่', 'Open')}</span>
            ) : p.available ? (
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                disabled={!canOpen}
                aria-label={tr(`เปิด ${p.name}`, `Open ${p.name}`)}
                onClick={() => void project?.open(p.path)}
              >
                {tr('เปิด', 'Open')}
              </button>
            ) : (
              <>
                <span className="bt-badge bt-badge--warning">{tr('ไม่พบโฟลเดอร์', 'Folder not found')}</span>
                <button
                  type="button"
                  className="bt-btn bt-btn--ghost bt-btn--sm"
                  aria-label={tr(`ลบ ${p.name} ออกจากรายการ`, `Remove ${p.name} from the list`)}
                  onClick={() => void project?.forgetRecent(p.path)}
                >
                  {tr('ลบออกจากรายการ', 'Remove from list')}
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
  const tr = useT();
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
        {running
          ? `${tr('กำลังนำเข้า…', 'Importing…')} ${job ? percent(job.progress, 0) : ''}`
          : tr('นำเข้า Project (.zip)', 'Import Project (.zip)')}
      </button>
      {failure && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="home-import-error">
          {workErrorMessage(failure)}
        </div>
      )}
    </>
  );
}
