/**
 * Project Settings (BT-04.01.07): details of the open Project, rename it, change its task.
 *
 * - The folder keeps its name when the Project is renamed (it is open and locked); the page says so.
 * - The task can change only while the Project has no annotations or training runs (the engine checks again).
 * - Task options follow the licence with has() (`forge.task.*`), never the edition name.
 * - A read-only Project (expired licence, newer schema, read-only folder) can be viewed, not changed.
 */
import { useCallback, useEffect, useId, useState, type SyntheticEvent } from 'react';
import type {
  BackupResult,
  ForgeError,
  OpenProjectInfo,
  ProjectSettings,
  ProjectTask,
  ProjectUpdate,
} from '../../../shared/ipc';
import type { LicenseContextValue } from '../license/LicenseContext';
import { formatDateTime } from '../license/messages';
import { useOptionalProject } from '../project/ProjectContext';
import {
  NAME_MAX,
  TASK_OPTIONS,
  formatBytes,
  isTaskIncluded,
  nameProblem,
  readOnlyMessage,
  settingsErrorMessage,
  taskLabel,
} from '../project/project';
import { hrefFor } from '../routes';
import { locale, useT } from '../i18n';
import { percent, useJob, workErrorMessage } from '../work/work';

export function ProjectSettingsView({ license }: { license: LicenseContextValue | null }) {
  const project = useOptionalProject();
  const current = project?.current ?? null;
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [loadError, setLoadError] = useState<ForgeError | null>(null);
  const tr = useT();

  const load = useCallback(async (): Promise<void> => {
    const res = await window.forge?.project.settings();
    if (!res) return;
    if (res.ok) {
      setSettings(res.value);
      setLoadError(null);
    } else setLoadError(res.error);
  }, []);

  // Reload when another Project is opened, or after a change was saved (updated_at moves)
  const key = current ? `${current.path}|${current.updated_at}` : null;
  useEffect(() => {
    if (key === null) return;
    const run = { cancelled: false };
    void window.forge?.project.settings().then((res) => {
      if (run.cancelled) return;
      if (res.ok) {
        setSettings(res.value);
        setLoadError(null);
      } else setLoadError(res.error);
    });
    return () => {
      run.cancelled = true;
    };
  }, [key]);

  if (!current)
    return (
      <section className="bt-empty project-settings__empty" data-testid="project-settings-none">
        <h2 className="bt-h3">{tr('ยังไม่ได้เปิด Project', 'No Project open')}</h2>
        <p>
          {tr(
            'เปิดหรือสร้าง Project ที่หน้าหลักก่อน แล้วกลับมาตั้งค่าที่นี่',
            'Open or create a Project on the Home page first, then come back here to change its settings',
          )}
        </p>
        <a className="bt-btn bt-btn--primary" href={hrefFor('home')}>
          {tr('ไปหน้าหลัก', 'Go to Home')}
        </a>
      </section>
    );

  return (
    <div className="project-settings" data-testid="project-settings">
      {loadError && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="project-settings-load-error">
          {settingsErrorMessage(loadError)}{' '}
          <button type="button" className="bt-btn bt-btn--ghost bt-btn--sm" onClick={() => void load()}>
            {tr('ลองอีกครั้ง', 'Try again')}
          </button>
        </div>
      )}
      {settings && settings.path === current.path ? (
        <>
          <EditForm
            key={settings.path}
            settings={settings}
            license={license}
            onSaved={(info) => {
              setSettings((prev) => (prev ? { ...prev, ...info } : prev));
            }}
          />
          <BackupCard
            onDone={() => {
              void load();
            }}
          />
          <Details settings={settings} />
        </>
      ) : (
        !loadError && (
          <p className="bt-caption" aria-live="polite">
            {tr('กำลังอ่านข้อมูล Project…', 'Loading Project details…')}
          </p>
        )
      )}
    </div>
  );
}

function EditForm({
  settings,
  license,
  onSaved,
}: {
  settings: ProjectSettings;
  license: LicenseContextValue | null;
  onSaved: (info: OpenProjectInfo) => void;
}) {
  const project = useOptionalProject();
  const ids = useId();
  const status = license?.status ?? null;
  const [name, setName] = useState(settings.name);
  const [task, setTask] = useState<ProjectTask>(settings.task);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ForgeError | null>(null);
  const [saved, setSaved] = useState(false);
  const tr = useT();

  const readOnly = settings.read_only;
  const licenceUsable = status?.usable === true;
  const canEdit = !readOnly && licenceUsable;
  const problem = nameProblem(name);
  const cleanName = name.normalize('NFC').trim();
  const changes: ProjectUpdate = {};
  if (cleanName !== settings.name) changes.name = name;
  if (task !== settings.task) changes.task = task;
  const dirty = Object.keys(changes).length > 0;

  const submit = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (!canEdit || !dirty || problem || busy || !project) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await project.update(changes);
      if (res.ok) {
        onSaved(res.value);
        setSaved(true);
      } else setError(res.error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="project-settings__card bt-card"
      onSubmit={(e) => void submit(e)}
      aria-labelledby={`${ids}-t`}
    >
      <h2 id={`${ids}-t`} className="bt-h3">
        {tr('ชื่อและประเภทงาน', 'Name and task type')}
      </h2>
      {readOnly && (
        <div className="bt-alert bt-alert--warning" data-testid="project-settings-read-only">
          {readOnlyMessage(settings.read_only_reason)}
        </div>
      )}
      {!readOnly && !licenceUsable && (
        <div className="bt-alert bt-alert--warning" data-testid="project-settings-licence">
          {tr(
            'สิทธิ์ใช้งานตอนนี้แก้ไข Project ไม่ได้ ดูรายละเอียดที่ ตั้งค่า › สิทธิ์ใช้งาน',
            'Your current License cannot edit Projects. See Settings › License for details',
          )}
        </div>
      )}

      <div className="bt-field">
        <label className="bt-label" htmlFor={`${ids}-name`}>
          {tr('ชื่อ Project', 'Project name')}
        </label>
        <input
          id={`${ids}-name`}
          className="bt-input"
          data-testid="project-settings-name"
          value={name}
          maxLength={NAME_MAX * 2}
          disabled={!canEdit || busy}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${ids}-name-help`}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
            setError(null);
          }}
        />
        <p id={`${ids}-name-help`} className="bt-caption">
          {problem ? (
            <span className="project-dialog__problem">{problem}</span>
          ) : (
            tr(
              'เปลี่ยนเฉพาะชื่อที่แสดงในโปรแกรม โฟลเดอร์ของ Project ใช้ชื่อเดิม',
              'Changes only the name shown in the app. The Project folder keeps its name',
            )
          )}
        </p>
      </div>

      <fieldset className="project-dialog__tasks" data-testid="project-settings-tasks">
        <legend className="bt-label">{tr('ประเภทงาน', 'Task type')}</legend>
        {settings.task_locked && (
          <p className="bt-caption" data-testid="project-settings-task-locked">
            {tr(
              'เปลี่ยนประเภทงานไม่ได้แล้ว เพราะ Project มี Annotation หรือผล Training',
              'The task type can no longer change because the Project has Annotations or Training results',
            )}
          </p>
        )}
        {TASK_OPTIONS.map((o) => {
          const included = isTaskIncluded(status, o);
          const isCurrent = o.task === settings.task;
          const selectable = canEdit && !settings.task_locked && (included || isCurrent);
          return (
            <label
              key={o.task}
              className="project-dialog__task"
              data-included={included}
              data-testid={`project-settings-task-${o.task}`}
            >
              <input
                type="radio"
                name={`${ids}-task`}
                value={o.task}
                checked={task === o.task}
                disabled={!selectable || busy}
                onChange={() => {
                  setTask(o.task);
                  setSaved(false);
                  setError(null);
                }}
              />
              <span>
                <strong>{o.label}</strong>
                <span className="bt-caption">{o.description}</span>
                {!included && (
                  <span className="bt-badge bt-badge--neutral">
                    {tr('ไม่รวมในสิทธิ์ของคุณ', 'Not included in your License')}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>

      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="project-settings-error">
          {settingsErrorMessage(error)}
        </div>
      )}
      {saved && !dirty && (
        <div className="bt-alert bt-alert--success" role="status" data-testid="project-settings-saved">
          {tr('บันทึกแล้ว', 'Saved')}
        </div>
      )}

      <div className="project-settings__actions">
        <button
          type="submit"
          className="bt-btn bt-btn--primary"
          data-testid="project-settings-save"
          disabled={!canEdit || !dirty || problem !== null || busy}
        >
          {busy ? tr('กำลังบันทึก…', 'Saving…') : tr('บันทึก', 'Save')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost"
          disabled={!dirty || busy}
          onClick={() => {
            setName(settings.name);
            setTask(settings.task);
            setError(null);
          }}
        >
          {tr('ยกเลิกการแก้ไข', 'Discard changes')}
        </button>
      </div>
    </form>
  );
}

function Details({ settings }: { settings: ProjectSettings }) {
  const tr = useT();
  const loc = locale();
  const size = settings.size_complete
    ? tr(
        `${formatBytes(settings.size_bytes)} · ${settings.size_files.toLocaleString(loc)} ไฟล์`,
        `${formatBytes(settings.size_bytes)} · ${settings.size_files.toLocaleString(loc)} files`,
      )
    : tr(
        `มากกว่า ${formatBytes(settings.size_bytes)} (นับ ${settings.size_files.toLocaleString(loc)} ไฟล์แรก)`,
        `More than ${formatBytes(settings.size_bytes)} (counted the first ${settings.size_files.toLocaleString(loc)} files)`,
      );
  const rows: [string, string, string][] = [
    [tr('ประเภทงาน', 'Task type'), taskLabel(settings.task), 'task'],
    [tr('ตำแหน่ง', 'Location'), settings.path, 'path'],
    [tr('ขนาดบนดิสก์', 'Size on disk'), size, 'size'],
    [tr('รูปภาพ', 'Images'), settings.images.toLocaleString(loc), 'images'],
    ['Annotation', settings.annotations.toLocaleString(loc), 'annotations'],
    ['Class', settings.classes.toLocaleString(loc), 'classes'],
    ['Training', settings.training_runs.toLocaleString(loc), 'training'],
    [tr('โมเดล', 'Models'), settings.models.toLocaleString(loc), 'models'],
    [tr('สร้างเมื่อ', 'Created'), formatDateTime(settings.created_at), 'created'],
    [tr('แก้ไขล่าสุด', 'Last modified'), formatDateTime(settings.updated_at), 'updated'],
    [
      tr('สร้างด้วย Vision Forge', 'Created with Vision Forge'),
      settings.created_with_app_version ?? '-',
      'app-version',
    ],
    [tr('รุ่นรูปแบบไฟล์ (schema)', 'File format version (schema)'), String(settings.schema_version), 'schema'],
    [
      tr('สำรองข้อมูลล่าสุด', 'Last backup'),
      settings.last_backup_at ? formatDateTime(settings.last_backup_at) : tr('ยังไม่เคย', 'Never'),
      'backup',
    ],
    ['Project ID', settings.id, 'id'],
  ];
  return (
    <section className="project-settings__card bt-card" aria-labelledby="project-details-title">
      <h2 id="project-details-title" className="bt-h3">
        {tr('ข้อมูล Project', 'Project details')}
      </h2>
      <dl className="project-settings__details" data-testid="project-settings-details">
        {rows.map(([label, value, k]) => (
          <div key={k} data-key={k}>
            <dt className="bt-caption">{label}</dt>
            <dd className={k === 'path' || k === 'id' ? 'bt-mono' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="bt-caption">
        {tr(
          'ข้อมูลทั้งหมดอยู่ในโฟลเดอร์ Project บนเครื่องนี้ ไม่มีการส่งขึ้น Cloud',
          'All data stays in the Project folder on this computer. Nothing is uploaded to the Cloud',
        )}
      </p>
    </section>
  );
}

/** BT-04.01.08: one zip file with the database, images, runs and exports, checked after writing. */
function BackupCard({ onDone }: { onDone: () => void }) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [starting, setStarting] = useState(false);
  const tr = useT();
  const job = useJob<BackupResult>(jobId, (j) => {
    if (j.status === 'completed') onDone();
  });
  const running = starting || job?.status === 'running';

  const start = async () => {
    setStarting(true);
    setError(null);
    const res = await window.forge?.project.backup();
    setStarting(false);
    if (!res) return; // dialog cancelled
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };
  const verifying = (job?.detail as { phase?: string } | undefined)?.phase === 'verifying';

  return (
    <section className="project-settings__card bt-card" aria-labelledby="project-backup-title">
      <h2 id="project-backup-title" className="bt-h3">
        {tr('สำรองข้อมูล / Export Project', 'Backup / Export Project')}
      </h2>
      <p className="bt-caption">
        {tr(
          'สร้างไฟล์ .zip หนึ่งไฟล์ที่มีฐานข้อมูล รูปภาพ ผลการ Train และโมเดลที่ Export ไว้ ตรวจไฟล์ซ้ำหลังเขียนเสร็จ ทำได้ขณะเปิด Project อยู่ ไฟล์อยู่บนเครื่องหรือไดรฟ์ที่คุณเลือกเท่านั้น',
          'Creates one .zip file with the database, images, Training results and exported models, and checks it after writing. Works while the Project is open. The file stays on the computer or drive you choose',
        )}
      </p>
      <button
        type="button"
        className="bt-btn bt-btn--secondary"
        disabled={running}
        onClick={() => void start()}
        data-testid="project-backup-start"
      >
        {running ? tr('กำลังสำรองข้อมูล…', 'Backing up…') : tr('สำรองข้อมูลตอนนี้', 'Back up now')}
      </button>
      {job?.status === 'running' && (
        <p aria-live="polite" data-testid="project-backup-progress">
          {verifying
            ? tr('กำลังตรวจไฟล์สำรอง…', 'Checking backup file…')
            : tr(`กำลังเขียนไฟล์ ${percent(job.progress)}`, `Writing file ${percent(job.progress)}`)}
        </p>
      )}
      {job?.status === 'completed' && job.result && (
        <div className="bt-alert bt-alert--success" role="status" data-testid="project-backup-done">
          {tr('สำรองข้อมูลเสร็จและตรวจแล้ว:', 'Backup complete and verified:')} <strong>{job.result.file}</strong>{' '}
          ({formatBytes(job.result.bytes)}, {job.result.files.toLocaleString(locale())} {tr('ไฟล์', 'files')})
          <div className="bt-caption bt-mono">{job.result.folder}</div>
        </div>
      )}
      {(error ?? (job?.status === 'failed' ? job.error : null)) && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="project-backup-error">
          {workErrorMessage((error ?? job?.error) as ForgeError)}
        </div>
      )}
      <p className="bt-caption">
        {tr(
          'ใช้ไฟล์นี้ย้าย Project ไปเครื่องอื่น หรือกู้คืนได้ที่หน้าหลัก ปุ่ม "นำเข้า Project (.zip)"',
          'Use this file to move the Project to another computer, or restore it from the Home page with "Import Project (.zip)"',
        )}
      </p>
    </section>
  );
}
