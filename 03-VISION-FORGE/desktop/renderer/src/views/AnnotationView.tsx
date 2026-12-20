/**
 * Annotation Studio (BT-04.04). Image Classification: one picture at a time, a key per class; 1–9 sets the
 * class and moves to the next picture, 0 clears, ← / → move. Detection and Segmentation Projects use the
 * shape editor (boxes, polygons, brush / eraser masks).
 */
import { useCallback, useState, type KeyboardEvent } from 'react';
import { imageUrl, type ForgeError, type LicenseStatus, type OpenProjectInfo } from '../../../shared/ipc';
import { readOnlyMessage } from '../project/project';
import { useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, workErrorMessage } from '../work/work';
import { useClasses } from './DatasetView';
import { ShapeEditor } from '../annotate/ShapeEditor';
import { AutoLabelPanel } from '../annotate/AutoLabelPanel';
import { ImagePager, useOpenImageFromHash, usePagedImages } from '../annotate/ImagePager';

export function AnnotationView({
  project,
  license = null,
}: {
  project: OpenProjectInfo;
  license?: LicenseStatus | null;
}) {
  const tr = useT();
  const [revision, setRevision] = useState(0);
  // BUG-02: Auto Label is rewriting annotations on the host; the editor must not save over them meanwhile.
  const [aiWriting, setAiWriting] = useState(false);
  const { classes } = useClasses();
  const [onlyUnlabeled, setOnlyUnlabeled] = useState(true);
  const [error, setError] = useState<ForgeError | null>(null);
  const pages = usePagedImages(onlyUnlabeled ? 'unlabeled' : 'all');
  const { at, total, item, go: setIndex, reload, error: loadError } = pages;
  // a picture double-clicked on the Dataset page (Detection / Segmentation: ShapeEditor does the same)
  const { setIndex: jumpTo } = pages;
  const openFromDataset = useCallback(
    (index: number) => {
      setOnlyUnlabeled(false);
      jumpTo(index);
    },
    [jumpTo],
  );
  useOpenImageFromHash(project.task === 'classification', openFromDataset);

  if (project.task !== 'classification')
    return (
      <>
        <AutoLabelPanel
          project={project}
          license={license}
          onChanged={() => {
            setRevision((r) => r + 1);
          }}
          onWriting={setAiWriting}
        />
        <ShapeEditor
          key={revision}
          project={project}
          classes={classes}
          locked={aiWriting}
          assist={license?.features['forge.annotation.ai_assist'] === true}
        />
      </>
    );

  const readOnly = project.read_only;

  const setLabel = async (classId: number | null) => {
    if (!item || readOnly) return;
    const res = await call('annotation.setLabel', { image_ids: [item.id], class_id: classId });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    // Showing only unlabelled pictures: the labelled one leaves the list, so the same index is the next one.
    if (classId !== null && !onlyUnlabeled) setIndex(at + 1);
    reload();
  };

  const step = async (which: 'history.undo' | 'history.redo') => {
    if (readOnly) return;
    const res = await call(which, {});
    if (res.ok) {
      setError(null);
      reload();
    } else if (res.error.reason !== 'empty') setError(res.error);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
      e.preventDefault();
      void step('history.redo');
    } else if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      void step('history.undo');
    } else if (/^[1-9]$/.test(e.key)) {
      const c = classes[Number(e.key) - 1];
      if (c) void setLabel(c.id);
    } else if (e.key === '0') void setLabel(null);
    else if (e.key === 'ArrowRight') setIndex(at + 1);
    else if (e.key === 'ArrowLeft') setIndex(Math.max(at - 1, 0));
  };

  const current = item?.class_id === null || !item ? undefined : classes.find((c) => c.id === item.class_id);

  return (
    <div className="work annotate" data-testid="annotation-view">
      <AutoLabelPanel project={project} license={license} onChanged={reload} />
      {readOnly && (
        <div className="bt-alert bt-alert--warning" role="status">
          {readOnlyMessage(project.read_only_reason)}
        </div>
      )}
      {(error ?? loadError) && (
        <div className="bt-alert bt-alert--danger" role="alert">
          {workErrorMessage((error ?? loadError) as ForgeError)}
        </div>
      )}
      <div className="work__toolbar">
        <label className="bt-check">
          <input
            type="checkbox"
            checked={onlyUnlabeled}
            onChange={(e) => {
              setOnlyUnlabeled(e.target.checked);
              setIndex(0);
            }}
          />
          {tr('แสดงเฉพาะรูปที่ยังไม่ติดป้าย', 'Show unlabeled images only')}
        </label>
        <span className="work__summary">
          {total === 0
            ? tr('ไม่มีรูป', 'No images')
            : tr(`รูปที่ ${String(at + 1)} จาก ${String(total)}`, `Image ${String(at + 1)} of ${String(total)}`)}
        </span>
      </div>

      {classes.length === 0 ? (
        <div className="bt-empty">
          {tr('ยังไม่มี Class เพิ่ม Class ที่หน้า', 'No Classes yet. Add Classes on the')}{' '}
          <a href={hrefFor('dataset')}>Dataset</a> {tr('ก่อน', 'page first.')}
        </div>
      ) : !item ? (
        <div className="bt-empty" data-testid="annotation-done">
          {onlyUnlabeled
            ? tr('ติดป้ายครบทุกรูปแล้ว', 'All images are labeled')
            : tr('ยังไม่มีรูปภาพ นำเข้าที่หน้า Dataset', 'No images yet. Import them on the Dataset page.')}
        </div>
      ) : (
        <div
          className="annotate__stage"
          tabIndex={0}
          onKeyDown={onKey}
          aria-label={tr('กด 1–9 เพื่อเลือก Class', 'Press 1–9 to choose a Class')}
          data-testid="annotation-stage"
        >
          <figure className="annotate__figure">
            <img
              src={imageUrl(project.id, item.id, 'full')}
              alt={tr(`รูปที่ ${String(at + 1)}`, `Image ${String(at + 1)}`)}
            />
            <figcaption>
              {item.width} × {item.height} px ·{' '}
              {current ? (
                <strong style={{ color: current.color }}>{current.name}</strong>
              ) : (
                tr('ยังไม่ติดป้าย', 'Unlabeled')
              )}
            </figcaption>
          </figure>
          <div className="annotate__classes" role="group" aria-label="Class">
            {classes.map((c, i) => (
              <button
                key={c.id}
                type="button"
                className={`bt-btn ${item.class_id === c.id ? 'bt-btn--primary' : 'bt-btn--secondary'}`}
                disabled={readOnly}
                onClick={() => void setLabel(c.id)}
              >
                {i < 9 && <kbd className="dataset__key">{i + 1}</kbd>}
                <span className="dataset__swatch" style={{ background: c.color }} aria-hidden="true" />
                {c.name}
              </button>
            ))}
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              disabled={readOnly}
              onClick={() => void setLabel(null)}
            >
              <kbd className="dataset__key">0</kbd> {tr('ล้างป้าย', 'Clear label')}
            </button>
          </div>
          <div className="annotate__nav">
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              disabled={at === 0}
              onClick={() => {
                setIndex(at - 1);
              }}
            >
              ← {tr('ก่อนหน้า', 'Previous')}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              disabled={at + 1 >= total}
              onClick={() => {
                setIndex(at + 1);
              }}
            >
              {tr('ถัดไป', 'Next')} →
            </button>
            <ImagePager at={at} total={total} onGo={setIndex} />
          </div>
        </div>
      )}
    </div>
  );
}
