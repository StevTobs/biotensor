/**
 * Dataset (BT-04.03.01 Import Image, .02 Import Folder, .10 Class Management) and classification labels
 * (BT-04.04 Image Classification) for the open Project.
 *
 * - Pictures are picked in the system dialog (main process); the page never sees file paths. Duplicates and
 *   damaged files are skipped by the engine host and counted.
 * - Select pictures (click, Shift+click, Ctrl+A) and press 1–9 for a class, 0 to clear the label.
 * - Removing a picture takes it out of the dataset only; the original file the user picked is never touched.
 */
import { useCallback, useMemo, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import {
  imageUrl,
  type ForgeError,
  type ImageFilter,
  type ImageItem,
  type ImportCounts,
  type OpenProjectInfo,
  type ProjectClass,
} from '../../../shared/ipc';
import { annotationHrefFor, pageNumbers } from '../annotate/ImagePager';
import { readOnlyMessage } from '../project/project';
import { useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, useJob, useLoad, workErrorMessage } from '../work/work';
import { DatasetToolsPanel } from './DatasetTools';

const PAGE = 120;
const datasetStats = () => call('dataset.stats', {});

export function NoProject({ what }: { what: string }) {
  const tr = useT();
  return (
    <section className="bt-empty work__empty" data-testid="work-no-project">
      <h2 className="bt-h3">{tr('ยังไม่ได้เปิด Project', 'No Project open')}</h2>
      <p>
        {tr(
          `เปิดหรือสร้าง Project ที่หน้าหลักก่อน แล้วกลับมาที่${what}`,
          'Open or create a Project on the Home page first, then come back here.',
        )}
      </p>
      <a className="bt-btn bt-btn--primary" href={hrefFor('home')}>
        {tr('ไปหน้าหลัก', 'Go to Home')}
      </a>
    </section>
  );
}

const listClasses = () => call('class.list', {});

export function useClasses() {
  const { value, reload } = useLoad(listClasses);
  return { classes: value?.classes ?? [], reload };
}

const historyState = () => call('history.state', {});

export function DatasetView({ project }: { project: OpenProjectInfo }) {
  const tr = useT();
  const readOnly = project.read_only;
  const canLabel = project.task === 'classification';
  const { classes, reload: reloadClasses } = useClasses();
  const [filter, setFilter] = useState<ImageFilter>('all');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [importJob, setImportJob] = useState<string | null>(null);
  const [newClass, setNewClass] = useState('');
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);

  const listImages = useCallback(
    () => call('dataset.list', { offset: page * PAGE, limit: PAGE, filter }),
    [page, filter],
  );
  const { value: list, error: listError, reload: reloadList } = useLoad(listImages);
  const { value: stats, reload: reloadStats } = useLoad(datasetStats);
  const items: ImageItem[] = list?.items ?? [];
  const total = list?.total ?? 0;
  const { value: history, reload: reloadHistory } = useLoad(historyState);
  const load = useCallback(() => {
    reloadList();
    reloadStats();
    reloadHistory();
  }, [reloadList, reloadStats, reloadHistory]);

  const job = useJob<ImportCounts>(importJob, () => {
    load();
  });
  const importing = job?.status === 'running' || (importJob !== null && job === null);

  const counts = useMemo(() => {
    const m = new Map<number, number>();
    for (const c of stats?.per_class ?? []) m.set(c.class_id, c.count);
    return m;
  }, [stats]);
  const classById = useMemo(() => new Map(classes.map((c) => [c.id, c])), [classes]);

  const startImport = async (kind: 'files' | 'folder') => {
    setError(null);
    const res = await window.forge?.work.importImages(kind);
    if (!res) return;
    if (res.ok) setImportJob(res.value.job_id);
    else setError(res.error);
  };

  const label = async (classId: number | null, ids = [...selected]) => {
    if (ids.length === 0 || readOnly || !canLabel) return;
    const res = await call('annotation.setLabel', { image_ids: ids, class_id: classId });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    // In a filtered view the labelled pictures leave the list: do not keep an invisible selection.
    if (filter !== 'all') setSelected(new Set());
    load();
  };

  const removeSelected = async () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    if (
      !window.confirm(
        tr(
          `นำรูป ${String(ids.length)} รูปออกจาก Dataset? (ไฟล์ต้นฉบับของคุณไม่ถูกลบ)`,
          `Remove ${String(ids.length)} image(s) from the Dataset? (Your original files are not deleted.)`,
        ),
      )
    )
      return;
    const res = await call('dataset.remove', { image_ids: ids });
    if (!res.ok) setError(res.error);
    setSelected(new Set());
    load();
  };

  const addClass = async (e: SyntheticEvent) => {
    e.preventDefault();
    const name = newClass.trim();
    if (!name) return;
    const res = await call('class.create', { name });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNewClass('');
    setError(null);
    reloadClasses();
  };

  const saveRename = async (e: SyntheticEvent) => {
    e.preventDefault();
    if (!editing) return;
    const res = await call('class.update', { id: editing.id, name: editing.name.trim() });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setEditing(null);
    reloadClasses();
  };

  const deleteClass = async (c: ProjectClass) => {
    const n = counts.get(c.id) ?? 0;
    const msg = n
      ? tr(
          `ลบ Class "${c.name}"? ป้ายกำกับของรูป ${String(n)} รูปจะถูกลบด้วย (รูปยังอยู่)`,
          `Delete Class "${c.name}"? Labels on ${String(n)} image(s) will also be removed (the images stay).`,
        )
      : tr(`ลบ Class "${c.name}"?`, `Delete Class "${c.name}"?`);
    if (!window.confirm(msg)) return;
    const res = await call('class.delete', { id: c.id });
    if (!res.ok) setError(res.error);
    if (filter === c.id) setFilter('all');
    reloadClasses();
    load();
  };

  const toggle = (
    id: number,
    index: number,
    e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) => {
    setSelected((prev) => {
      const next = new Set(e.ctrlKey || e.metaKey || e.shiftKey ? prev : []);
      if (e.shiftKey && anchor !== null) {
        const [a, b] = [Math.min(anchor, index), Math.max(anchor, index)];
        for (const it of items.slice(a, b + 1)) next.add(it.id);
      } else if (prev.has(id) && (e.ctrlKey || e.metaKey || prev.size === 1)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (!e.shiftKey) setAnchor(index);
  };

  const step = async (which: 'history.undo' | 'history.redo') => {
    if (readOnly) return;
    const res = await call(which, {});
    if (!res.ok) {
      if (res.error.code !== 'BT-ENG-2108' || res.error.reason !== 'empty') setError(res.error);
      reloadHistory();
      return;
    }
    setError(null);
    setSelected(new Set());
    reloadClasses();
    reloadHistory();
    load();
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
      e.preventDefault();
      void step('history.redo');
      return;
    }
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      void step('history.undo');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelected(new Set(items.map((i) => i.id)));
      return;
    }
    if (e.key === 'Escape') setSelected(new Set());
    if (/^[1-9]$/.test(e.key)) {
      const c = classes[Number(e.key) - 1];
      if (c) void label(c.id);
    }
    if (e.key === '0' || e.key === 'Backspace') void label(null);
    if (e.key === 'Delete') void removeSelected();
  };

  const pages = Math.max(1, Math.ceil(total / PAGE));
  const progress = job?.detail as Partial<ImportCounts> | undefined;

  return (
    <div className="work dataset" data-testid="dataset-view">
      {readOnly && (
        <div className="bt-alert bt-alert--warning" role="status">
          {readOnlyMessage(project.read_only_reason)}
        </div>
      )}
      {!canLabel && (
        <div className="bt-alert dataset__task-note" role="status" data-testid="dataset-task-note">
          <span>
            {project.task === 'detection'
              ? tr(
                  'Project แบบ Object Detection: นำเข้ารูปและสร้าง Class ที่หน้านี้ แล้ววาดกรอบรอบวัตถุที่หน้า Annotation',
                  'Object Detection Project: import pictures and create Classes here, then draw boxes around objects on the Annotation page',
                )
              : tr(
                  'Project แบบ Segmentation: นำเข้ารูปและสร้าง Class ที่หน้านี้ แล้ววาดรูปร่างวัตถุ (Polygon) ที่หน้า Annotation',
                  'Segmentation Project: import pictures and create Classes here, then draw object outlines (polygons) on the Annotation page',
                )}{' '}
            <a href={hrefFor('annotation')} data-testid="dataset-go-annotation">
              {tr('ไปหน้า Annotation', 'Go to Annotation')}
            </a>
          </span>
        </div>
      )}
      {(error ?? listError) && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="dataset-error">
          {workErrorMessage((error ?? listError) as ForgeError)}
        </div>
      )}

      <div className="work__toolbar">
        <button
          type="button"
          className="bt-btn bt-btn--primary"
          disabled={readOnly || importing}
          onClick={() => void startImport('files')}
          data-testid="dataset-import-files"
        >
          {tr('นำเข้ารูปภาพ', 'Import images')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--secondary"
          disabled={readOnly || importing}
          onClick={() => void startImport('folder')}
          data-testid="dataset-import-folder"
        >
          {tr('นำเข้าทั้งโฟลเดอร์', 'Import folder')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          disabled={readOnly || !history?.undo}
          title={
            history?.undo
              ? tr(`ย้อนกลับ: ${history.undo} (Ctrl+Z)`, `Undo: ${history.undo} (Ctrl+Z)`)
              : tr('ไม่มีอะไรให้ย้อนกลับ', 'Nothing to undo')
          }
          onClick={() => void step('history.undo')}
          data-testid="dataset-undo"
        >
          ↶ {tr('ย้อนกลับ', 'Undo')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          disabled={readOnly || !history?.redo}
          title={
            history?.redo
              ? tr(`ทำซ้ำ: ${history.redo} (Ctrl+Y)`, `Redo: ${history.redo} (Ctrl+Y)`)
              : tr('ไม่มีอะไรให้ทำซ้ำ', 'Nothing to redo')
          }
          onClick={() => void step('history.redo')}
          data-testid="dataset-redo"
        >
          ↷ {tr('ทำซ้ำ', 'Redo')}
        </button>
        {stats && (
          <span className="work__summary" data-testid="dataset-summary">
            {tr('รูปทั้งหมด', 'Images')} <strong className="bt-num">{stats.images}</strong> ·{' '}
            {tr('ติดป้ายแล้ว', 'Labeled')} <strong className="bt-num">{stats.labeled}</strong> ·{' '}
            {tr('ยังไม่ติดป้าย', 'Unlabeled')} <strong className="bt-num">{stats.unlabeled}</strong>
          </span>
        )}
      </div>

      {job && (
        <div className="bt-card work__job" data-testid="dataset-import-status" aria-live="polite">
          {job.status === 'running' ? (
            <>
              <span>
                {tr(
                  `กำลังนำเข้า ${String(progress?.done ?? 0)} / ${String(progress?.total ?? '…')} รูป`,
                  `Importing ${String(progress?.done ?? 0)} / ${String(progress?.total ?? '…')} images`,
                )}
              </span>
              <div className="bt-progress" role="progressbar" aria-valuenow={Math.round(job.progress * 100)}>
                <div className="bt-progress__bar" style={{ width: `${String(job.progress * 100)}%` }} />
              </div>
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                onClick={() => void call('job.cancel', { id: job.id })}
              >
                {tr('หยุด', 'Stop')}
              </button>
            </>
          ) : job.status === 'failed' && job.error ? (
            <span className="work__job-error">{workErrorMessage(job.error)}</span>
          ) : (
            <span>
              {tr('นำเข้าเสร็จ: เพิ่ม', 'Import finished: added')}{' '}
              <strong>{String(progress?.imported ?? 0)}</strong> {tr('รูป', 'images')}
              {progress?.duplicates
                ? tr(
                    ` · ข้ามรูปซ้ำ ${String(progress.duplicates)}`,
                    ` · skipped duplicates ${String(progress.duplicates)}`,
                  )
                : ''}
              {progress?.corrupted
                ? tr(
                    ` · ข้ามไฟล์เสีย ${String(progress.corrupted)}`,
                    ` · skipped damaged files ${String(progress.corrupted)}`,
                  )
                : ''}
              {progress?.unsupported
                ? tr(
                    ` · ข้ามไฟล์ที่ไม่ใช่รูป ${String(progress.unsupported)}`,
                    ` · skipped non-image files ${String(progress.unsupported)}`,
                  )
                : ''}
              {job.status === 'cancelled' ? tr(' (หยุดก่อนครบ)', ' (stopped early)') : ''}
            </span>
          )}
        </div>
      )}

      <div className="dataset__body">
        <aside className="bt-card dataset__classes" aria-label="Class">
          <h2 className="bt-h3">Class</h2>
          <ul className="dataset__filters">
            {(
              [
                ['all', tr('ทั้งหมด', 'All'), stats?.images],
                ['unlabeled', tr('ยังไม่ติดป้าย', 'Unlabeled'), stats?.unlabeled],
                ['labeled', tr('ติดป้ายแล้ว', 'Labeled'), stats?.labeled],
              ] as const
            ).map(([f, text, n]) => (
              <li key={f}>
                <button
                  type="button"
                  className={`dataset__filter${filter === f ? ' is-active' : ''}`}
                  onClick={() => {
                    setFilter(f);
                    setPage(0);
                  }}
                >
                  {text} <span className="bt-num">{n ?? '-'}</span>
                </button>
              </li>
            ))}
          </ul>
          <ul className="dataset__class-list" data-testid="dataset-classes">
            {classes.map((c, i) => (
              <li key={c.id} className="dataset__class">
                {editing?.id === c.id ? (
                  <form onSubmit={(e) => void saveRename(e)} className="dataset__rename">
                    <input
                      className="bt-input"
                      value={editing.name}
                      aria-label={tr('ชื่อ Class ใหม่', 'New Class name')}
                      autoFocus
                      maxLength={100}
                      onChange={(e) => {
                        setEditing({ id: c.id, name: e.target.value });
                      }}
                    />
                    <button type="submit" className="bt-btn bt-btn--sm bt-btn--primary">
                      {tr('บันทึก', 'Save')}
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`dataset__filter${filter === c.id ? ' is-active' : ''}`}
                      onClick={() => {
                        setFilter(c.id);
                        setPage(0);
                      }}
                    >
                      <span className="dataset__swatch" style={{ background: c.color }} aria-hidden="true" />
                      {i < 9 && <kbd className="dataset__key">{i + 1}</kbd>}
                      <span className="dataset__class-name">{c.name}</span>
                      <span className="bt-num">{counts.get(c.id) ?? 0}</span>
                    </button>
                    {!readOnly && (
                      <span className="dataset__class-actions">
                        <button
                          type="button"
                          className="bt-btn bt-btn--ghost bt-btn--sm"
                          aria-label={tr(`เปลี่ยนชื่อ ${c.name}`, `Rename ${c.name}`)}
                          onClick={() => {
                            setEditing({ id: c.id, name: c.name });
                          }}
                        >
                          {tr('แก้', 'Edit')}
                        </button>
                        <button
                          type="button"
                          className="bt-btn bt-btn--ghost bt-btn--sm"
                          aria-label={tr(`ลบ ${c.name}`, `Delete ${c.name}`)}
                          onClick={() => void deleteClass(c)}
                        >
                          {tr('ลบ', 'Delete')}
                        </button>
                      </span>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <form className="dataset__add" onSubmit={(e) => void addClass(e)}>
              <input
                className="bt-input"
                placeholder={tr('ชื่อ Class ใหม่ เช่น ปกติ', 'New Class name, e.g. Normal')}
                aria-label={tr('ชื่อ Class ใหม่', 'New Class name')}
                maxLength={100}
                value={newClass}
                onChange={(e) => {
                  setNewClass(e.target.value);
                }}
                data-testid="dataset-new-class"
              />
              <button
                type="submit"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                data-testid="dataset-add-class"
              >
                {tr('เพิ่ม Class', 'Add Class')}
              </button>
            </form>
          )}
        </aside>

        <section className="dataset__main">
          {selected.size > 0 && (
            <div className="bt-card dataset__selection" data-testid="dataset-selection">
              <span>
                {tr('เลือก', 'Selected')} <strong>{selected.size}</strong> {tr('รูป', 'images')}
              </span>
              {canLabel &&
                !readOnly &&
                classes.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="bt-btn bt-btn--sm bt-btn--secondary"
                    onClick={() => void label(c.id)}
                  >
                    <span className="dataset__swatch" style={{ background: c.color }} aria-hidden="true" />
                    {c.name}
                  </button>
                ))}
              {canLabel && !readOnly && (
                <button
                  type="button"
                  className="bt-btn bt-btn--sm bt-btn--ghost"
                  onClick={() => void label(null)}
                >
                  {tr('ล้างป้าย', 'Clear label')}
                </button>
              )}
              {!readOnly && (
                <button
                  type="button"
                  className="bt-btn bt-btn--sm bt-btn--danger"
                  onClick={() => void removeSelected()}
                >
                  {tr('นำออกจาก Dataset', 'Remove from Dataset')}
                </button>
              )}
              <button
                type="button"
                className="bt-btn bt-btn--sm bt-btn--ghost"
                onClick={() => {
                  setSelected(new Set());
                }}
              >
                {tr('ยกเลิกการเลือก', 'Clear selection')}
              </button>
            </div>
          )}

          {items.length === 0 ? (
            <div className="bt-empty" data-testid="dataset-empty">
              {stats?.images
                ? tr('ไม่มีรูปในมุมมองนี้', 'No images in this view')
                : tr('ยังไม่มีรูปภาพ กด "นำเข้ารูปภาพ" เพื่อเริ่ม', 'No images yet. Click "Import images" to start.')}
            </div>
          ) : (
            <div
              className="dataset__grid"
              role="listbox"
              aria-multiselectable="true"
              aria-label={tr(
                'รูปภาพใน Dataset (กด 1–9 เพื่อติดป้าย, 0 เพื่อล้างป้าย)',
                'Images in the Dataset (press 1–9 to label, 0 to clear the label)',
              )}
              tabIndex={0}
              onKeyDown={onKey}
              data-testid="dataset-grid"
            >
              {items.map((it, index) => {
                const c = it.class_id === null ? undefined : classById.get(it.class_id);
                return (
                  <div
                    key={it.id}
                    role="option"
                    aria-selected={selected.has(it.id)}
                    className={`dataset__tile${selected.has(it.id) ? ' is-selected' : ''}`}
                    style={c ? { borderColor: c.color } : undefined}
                    onClick={(e) => {
                      toggle(it.id, index, e);
                    }}
                    onDoubleClick={() => {
                      window.location.hash = annotationHrefFor(it.id);
                    }}
                    title={tr('ดับเบิลคลิกเพื่อเปิดใน Annotation', 'Double-click to open in Annotation')}
                    data-testid="dataset-tile"
                  >
                    <img src={imageUrl(project.id, it.id)} alt="" loading="lazy" draggable={false} />
                    <a
                      className="dataset__open"
                      href={annotationHrefFor(it.id)}
                      aria-label={tr('เปิดใน Annotation', 'Open in Annotation')}
                      title={tr('เปิดใน Annotation', 'Open in Annotation')}
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation(); // opening is not also a selection click
                      }}
                      data-testid="dataset-open"
                    >
                      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                        <path
                          d="M6 3H3v10h10v-3M9 2h5v5M14 2 7 9"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </a>
                    <span
                      className={`dataset__tag${c ? '' : ' is-empty'}`}
                      style={c ? { background: c.color } : undefined}
                    >
                      {c ? c.name : tr('ยังไม่ติดป้าย', 'Unlabeled')}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          {pages > 1 && (
            <nav className="dataset__pages" aria-label={tr('หน้า', 'Pages')}>
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                disabled={page === 0}
                onClick={() => {
                  setPage(page - 1);
                }}
              >
                {tr('ก่อนหน้า', 'Previous')}
              </button>
              {pageNumbers(page, pages, 2).map((n, k) =>
                n === null ? (
                  <span key={`gap-${String(k)}`} className="pager__gap" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <button
                    key={n}
                    type="button"
                    className={`pager__num${n === page ? ' pager__num--on' : ''}`}
                    aria-current={n === page ? 'page' : undefined}
                    aria-label={`${tr('หน้า', 'Page')} ${String(n + 1)}`}
                    data-testid={`dataset-page-${String(n + 1)}`}
                    onClick={() => {
                      setPage(n);
                    }}
                  >
                    {n + 1}
                  </button>
                ),
              )}
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                disabled={page + 1 >= pages}
                onClick={() => {
                  setPage(page + 1);
                }}
              >
                {tr('ถัดไป', 'Next')}
              </button>
            </nav>
          )}
          <p className="bt-caption">
            {tr(
              'คลิกเพื่อเลือกรูป · ดับเบิลคลิกเปิดใน Annotation · Shift+คลิก เลือกเป็นช่วง · Ctrl+A เลือกทั้งหน้า · กด 1–9 ติดป้ายตาม Class · 0 ล้างป้าย · Delete นำออก',
              'Click to select · Double-click to open in Annotation · Shift+click to select a range · Ctrl+A to select the page · 1–9 to label by Class · 0 to clear the label · Delete to remove',
            )}
          </p>
        </section>
      </div>
      <DatasetToolsPanel
        project={project}
        readOnly={readOnly}
        onChanged={() => {
          load();
          reloadClasses();
        }}
      />
    </div>
  );
}
