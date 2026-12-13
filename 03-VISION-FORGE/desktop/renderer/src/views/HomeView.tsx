/**
 * Home Dashboard (BT-04.01.03).
 * Shows only real information: licence and engine state, what the licence includes, and the pipeline.
 * Create Project works from BT-04.01.04. Opening projects, recent projects and background jobs belong to later
 * steps (BT-04.01.05–06, BT-04.01.13): their places are here, marked with the step that fills them, never with
 * sample data.
 */
import { useState } from 'react';
import type { AppInfo, ProjectSummary } from '../../../shared/ipc';
import { CAPABILITY_GROUPS, hasLockedCapabilities, workflowNodesText } from '../license/capabilities';
import { can, type LicenseContextValue } from '../license/LicenseContext';
import { LINKS, daysUntil, editionLabel, formatDate, stateMessage } from '../license/messages';
import { CreateProjectDialog } from '../project/CreateProjectDialog';
import { taskLabel } from '../project/project';
import { ROUTES, hrefFor, type RouteId } from '../routes';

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
  const canCreate = status?.usable === true && window.forge?.project !== undefined;
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<ProjectSummary | null>(null);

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
            disabled
            aria-describedby="home-start-note"
          >
            เปิด Project
          </button>
        </div>
        <p id="home-start-note" className="bt-caption">
          <span className="bt-badge bt-badge--neutral">เปิด Project · BT-04.01.05</span>
        </p>
        {created && (
          <div className="bt-alert bt-alert--success" role="status" data-testid="home-project-created">
            <span aria-hidden="true">✓</span>
            <div>
              สร้าง Project <strong>{created.name}</strong> ({taskLabel(created.task)}) แล้ว
              <div className="bt-caption bt-mono" data-testid="home-project-created-path">
                {created.path}
              </div>
              <div className="bt-caption">การเปิด Project เพื่อทำงานต่อจะพร้อมใน BT-04.01.05</div>
            </div>
          </div>
        )}
        {creating && (
          <CreateProjectDialog
            open={creating}
            status={status}
            onClose={() => {
              setCreating(false);
            }}
            onCreated={(project) => {
              setCreated(project);
              setCreating(false);
            }}
          />
        )}
      </section>

      <section className="home__recent bt-card" aria-labelledby="home-recent-title">
        <h2 id="home-recent-title" className="bt-h3">
          Project ล่าสุด
        </h2>
        <div className="bt-empty home__empty" data-testid="home-recent-empty">
          <p>ยังไม่มี Project บนเครื่องนี้</p>
          <span className="bt-badge bt-badge--neutral">รายการ Project ล่าสุด · BT-04.01.06</span>
        </div>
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
                  <span className="bt-badge bt-badge--neutral">ยังไม่พร้อม · {route.step}</span>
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
          <dt>AI Engine</dt>
          <dd data-testid="home-engine">
            {license?.engineError ? 'ไม่ตอบสนอง' : status ? 'เชื่อมต่อแล้ว' : 'ยังไม่เชื่อมต่อ'}
          </dd>
          <dt>ความพร้อมของเครื่อง</dt>
          <dd>
            <a href={hrefFor('hardware')}>ตรวจ Hardware</a>{' '}
            <span className="bt-badge bt-badge--neutral">BT-04.02</span>
          </dd>
          <dt>งานที่กำลังทำ</dt>
          <dd data-testid="home-jobs">
            ไม่มี <span className="bt-badge bt-badge--neutral">Background Job Manager · BT-04.01.13</span>
          </dd>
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
