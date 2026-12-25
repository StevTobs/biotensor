/**
 * Dataset tools (BT-04.03.03-08, 13-14, 16-20): video frames, existing annotations, image quality, class balance,
 * leakage between splits, frozen versions and export. All work happens on this computer.
 */
import { useState } from 'react';
import type {
  AnnotationFormat,
  DatasetAnalysis,
  ForgeError,
  ForgeResult,
  OpenProjectInfo,
  QualityIssue,
  QualityReport,
  ShapeProblem,
  Spread,
} from '../../../shared/ipc';
import { imageUrl } from '../../../shared/ipc';
import { can, useOptionalLicense } from '../license/LicenseContext';
import { formatDateTime } from '../license/messages';
import { t, useT } from '../i18n';
import { call, percent, useJob, useLoad, workErrorMessage } from '../work/work';

const ISSUE: Record<QualityIssue, () => string> = {
  blurry: () => t('ภาพเบลอ', 'Blurry'),
  dark: () => t('มืดเกินไป', 'Too dark'),
  bright: () => t('สว่างเกินไป', 'Too bright'),
  low_contrast: () => t('คอนทราสต์ต่ำ', 'Low contrast'),
  small: () => t('ภาพเล็กเกินไป', 'Too small'),
  unreadable: () => t('อ่านไม่ได้', 'Unreadable'),
};

const FORMATS: { id: AnnotationFormat; label: string; tasks: OpenProjectInfo['task'][] }[] = [
  { id: 'imagefolder', label: 'Folder / Class (ImageFolder)', tasks: ['classification'] },
  { id: 'yolo', label: 'YOLO (.txt)', tasks: ['detection', 'instance-segmentation'] },
  { id: 'coco', label: 'COCO (.json)', tasks: ['detection', 'instance-segmentation'] },
  { id: 'voc', label: 'Pascal VOC (.xml)', tasks: ['detection'] },
];

const PROBLEM: Record<ShapeProblem, () => string> = {
  tiny: () => t('เล็กเกินไป (ด้านใดด้านหนึ่งต่ำกว่า 4 px)', 'Too small (a side under 4 px)'),
  outside: () => t('เลยขอบรูป', 'Outside the image'),
  degenerate: () => t('Polygon ไม่มีพื้นที่', 'Polygon with no area'),
  missing_mask: () => t('ไฟล์ Mask หาย', 'Mask file missing'),
  duplicate: () => t('ซ้อนกันเกือบทั้งหมด (Class เดียวกัน)', 'Almost fully overlapping (same Class)'),
};

const spread = (s: Spread | null, unit = '') =>
  s ? `${String(s.min)}${unit} / ${String(s.median)}${unit} / ${String(s.max)}${unit}` : '–';

const qualityReport = () => call('dataset.qualityReport', {});
const analysis = () => call('dataset.analysis', {});
const versions = () => call('dataset.versions', {});
// B-08: not asked at all when the licence does not include the feature (the engine refuses them too)
const notIncluded = <T,>(): Promise<ForgeResult<T>> =>
  Promise.resolve({ ok: false, error: { code: 'BT-ENG-2006', message: 'not included' } });
const QUALITY = 'forge.dataset.quality_analysis';
const VERSIONING = 'forge.dataset.versioning';

/** B-08: what a licence without the feature sees in place of the tool. */
function NotIncluded({ testId, label }: { testId: string; label: string }) {
  const tr = useT();
  return (
    <p className="bt-caption" data-testid={testId}>
      {tr(
        `สิทธิ์ใช้งานของคุณไม่รวม "${label}" ดูรายละเอียดสิทธิ์ที่หน้าหลัก`,
        `Your License does not include "${label}". See your License on the Home page.`,
      )}
    </p>
  );
}

export function DatasetToolsPanel({
  project,
  readOnly,
  onChanged,
}: {
  project: OpenProjectInfo;
  readOnly: boolean;
  onChanged: () => void;
}) {
  const tr = useT();
  const licence = useOptionalLicense()?.status ?? null; // no licence known = not included
  const hasQuality = can(licence, QUALITY);
  const hasVersions = can(licence, VERSIONING);
  const [error, setError] = useState<ForgeError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { value: report, reload: reloadReport } = useLoad<QualityReport>(
    hasQuality ? qualityReport : notIncluded<QualityReport>,
  );
  const { value: stats, reload: reloadStats } = useLoad<DatasetAnalysis>(
    hasQuality ? analysis : notIncluded<DatasetAnalysis>,
  );
  const { value: vlist, reload: reloadVersions } = useLoad(
    hasVersions ? versions : notIncluded<{ versions: never[] }>,
  );
  const [jobId, setJobId] = useState<string | null>(null);
  const [every, setEvery] = useState(1);
  const [maxFrames, setMaxFrames] = useState(300);
  const formats = FORMATS.filter((f) => f.tasks.includes(project.task));
  const [format, setFormat] = useState<AnnotationFormat>(formats[0]?.id ?? 'imagefolder');
  const [vName, setVName] = useState('');
  const [splitBy, setSplitBy] = useState<'image' | 'session'>('session');

  const job = useJob(jobId, (j) => {
    setJobId(null);
    if (j.status === 'failed' && j.error) setError(j.error);
    else if (j.status === 'completed') {
      if (j.kind === 'dataset_export') {
        const r = (j.result ?? {}) as { folder?: string; format?: string; left_out?: Record<string, number> };
        const skipped = Object.values(r.left_out ?? {}).reduce((a, b) => a + b, 0);
        setNote(
          [
            tr('Export Dataset เสร็จแล้ว', 'Dataset exported'),
            r.format === 'coco' ? 'COCO' : null,
            r.folder ?? null,
            skipped
              ? tr(
                  `ไม่ได้รวม ${String(skipped)} รายการ (ยังไม่ตรวจ ถูกปฏิเสธ หรือไฟล์หาย: ดู dataset.json)`,
                  `${String(skipped)} left out (unchecked, rejected or missing files: see dataset.json)`,
                )
              : null,
          ]
            .filter(Boolean)
            .join(' · '),
        );
      }
      if (j.kind === 'import') setNote(tr('นำเข้าเสร็จแล้ว', 'Import finished'));
    }
    reloadReport();
    reloadStats();
    reloadVersions();
    onChanged();
  });
  const busy = jobId !== null || job?.status === 'running';
  const shapeTask = project.task !== 'classification';

  const run = async (p: Promise<ForgeResult<{ job_id: string }> | null> | undefined) => {
    setError(null);
    setNote(null);
    const res = await p;
    if (!res) return;
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };

  const freeze = async () => {
    setError(null);
    const res = await call('dataset.freeze', { name: vName.trim(), split_by: splitBy });
    if (res.ok) {
      setVName('');
      setNote(tr(`สร้างเวอร์ชันแล้ว (${String(res.value.id)})`, `Version created (${String(res.value.id)})`));
      reloadVersions();
      reloadStats();
    } else setError(res.error);
  };

  return (
    <section className="bt-card dataset-tools" aria-labelledby="dataset-tools" data-testid="dataset-tools">
      <h2 id="dataset-tools" className="bt-h3">
        {tr('เครื่องมือ Dataset', 'Dataset tools')}
      </h2>
      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="tools-error">
          {workErrorMessage(error)}
        </div>
      )}
      {note && (
        <p className="bt-caption" role="status" data-testid="tools-note">
          {note}
        </p>
      )}
      {busy && (
        <p className="bt-caption" role="status" data-testid="tools-busy">
          {tr('กำลังทำงาน…', 'Working…')} {percent(job?.progress ?? 0, 0)}
        </p>
      )}

      <div className="dataset-tools__grid">
        <fieldset className="dataset-tools__group" disabled={readOnly || busy}>
          <legend>{tr('นำเข้าวิดีโอ', 'Import video')}</legend>
          <label className="bt-field">
            <span className="bt-label">{tr('ดึง 1 เฟรมทุก (วินาที)', 'One frame every (seconds)')}</span>
            <input
              className="bt-input"
              type="number"
              min={0.1}
              max={3600}
              step={0.1}
              value={every}
              onChange={(e) => {
                setEvery(Math.min(3600, Math.max(0.1, Number(e.target.value) || 1)));
              }}
            />
          </label>
          <label className="bt-field">
            <span className="bt-label">{tr('สูงสุดต่อวิดีโอ (เฟรม)', 'At most per video (frames)')}</span>
            <input
              className="bt-input"
              type="number"
              min={1}
              max={5000}
              value={maxFrames}
              onChange={(e) => {
                setMaxFrames(Math.min(5000, Math.max(1, Math.floor(Number(e.target.value) || 1))));
              }}
            />
          </label>
          <button
            type="button"
            className="bt-btn bt-btn--secondary"
            data-testid="tools-import-video"
            onClick={() =>
              void run(window.forge?.work.importVideo({ every_seconds: every, max_frames: maxFrames }))
            }
          >
            {tr('เลือกวิดีโอ…', 'Choose video…')}
          </button>
          <p className="bt-caption">
            {tr(
              'เฟรมจากวิดีโอเดียวกันถือเป็น Session เดียว แบ่งชุดข้อมูลแบบ Session จะไม่แยกไปคนละชุด',
              'Frames of one video form one session; a session split never puts them in different sets.',
            )}
          </p>
        </fieldset>

        <fieldset className="dataset-tools__group" disabled={readOnly || busy || formats.length === 0}>
          <legend>{tr('นำเข้า Annotation ที่มีอยู่', 'Import existing annotations')}</legend>
          <label className="bt-field">
            <span className="bt-label">{tr('รูปแบบ', 'Format')}</span>
            <select
              className="bt-select"
              value={format}
              onChange={(e) => {
                setFormat(e.target.value as AnnotationFormat);
              }}
              data-testid="tools-format"
            >
              {formats.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="bt-btn bt-btn--secondary"
            data-testid="tools-import-annotations"
            onClick={() => void run(window.forge?.work.importAnnotations(format))}
          >
            {format === 'coco' ? tr('เลือกไฟล์ .json…', 'Choose .json…') : tr('เลือกโฟลเดอร์…', 'Choose folder…')}
          </button>
        </fieldset>
      </div>

      {hasQuality ? (
        <>
          <h3 className="bt-h4">{tr('คุณภาพรูป', 'Image quality')}</h3>
          <div className="dataset-tools__row">
            <button
              type="button"
              className="bt-btn bt-btn--secondary"
              disabled={readOnly || busy}
              data-testid="tools-quality"
              onClick={() => void run(call('dataset.quality', {}))}
            >
              {tr('ตรวจคุณภาพรูป', 'Check image quality')}
            </button>
            {report?.assessed_at && (
              <span className="bt-caption">
                {tr('ตรวจล่าสุด', 'Last checked')} {formatDateTime(report.assessed_at)}
              </span>
            )}
          </div>
          {report?.assessed_at && (
            <div data-testid="tools-quality-result">
              <ul className="dataset-tools__chips">
                {Object.entries(report.issues ?? {}).map(([k, n]) => (
                  <li key={k} className="bt-badge bt-badge--warning">
                    {ISSUE[k as QualityIssue]()} {n}
                  </li>
                ))}
                <li className="bt-badge">
                  {tr('ภาพคล้ายกันมาก', 'Near-duplicates')}: {report.near_duplicate_images ?? 0} (
                  {report.near_duplicate_groups ?? 0} {tr('กลุ่ม', 'groups')})
                </li>
              </ul>
              {(report.flagged ?? []).length > 0 && (
                <ul className="dataset-tools__flagged">
                  {(report.flagged ?? []).slice(0, 24).map((f) => (
                    <li key={f.id} title={f.issues.map((i) => ISSUE[i]()).join(', ')}>
                      <img
                        src={imageUrl(project.id, f.id)}
                        alt={f.issues.map((i) => ISSUE[i]()).join(', ')}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <h3 className="bt-h4">
            {tr('ความสมดุลของ Class และการรั่วไหลของข้อมูล', 'Class balance and data leakage')}
          </h3>
          <div className="dataset-tools__row">
            <button
              type="button"
              className="bt-btn bt-btn--ghost bt-btn--sm"
              onClick={reloadStats}
              data-testid="tools-analysis-refresh"
            >
              {tr('คำนวณใหม่', 'Recount')}
            </button>
            <span className="bt-caption">
              {tr(
                'กดหลังติดป้ายหรือวาดเพิ่ม เพื่อดูตัวเลขล่าสุด',
                'Press after labeling or drawing more to see the latest numbers',
              )}
            </span>
          </div>
          {stats && (
            <div data-testid="tools-analysis">
              {stats.images !== undefined && (
                <p className="bt-caption" data-testid="tools-coverage">
                  {shapeTask
                    ? tr(
                        `รูป ${String(stats.images)} · วาดวัตถุแล้ว ${String(stats.annotated ?? 0)} · ยังไม่วาด ${String(stats.unannotated ?? 0)}`,
                        `Images ${String(stats.images)} · with objects ${String(stats.annotated ?? 0)} · none drawn ${String(stats.unannotated ?? 0)}`,
                      )
                    : tr(
                        `รูป ${String(stats.images)} · ติดป้ายแล้ว ${String(stats.annotated ?? 0)} · ยังไม่ติดป้าย ${String(stats.unannotated ?? 0)}`,
                        `Images ${String(stats.images)} · labeled ${String(stats.annotated ?? 0)} · unlabeled ${String(stats.unannotated ?? 0)}`,
                      )}
                  {stats.split &&
                    ` · Train / Val / Test ${String(stats.split.train ?? 0)} / ${String(stats.split.val ?? 0)} / ${String(stats.split.test ?? 0)}`}
                </p>
              )}
              {shapeTask && (
                <p className="bt-caption">
                  {tr('จำนวนวัตถุที่วาดต่อ Class (ในกี่รูป)', 'Objects drawn per Class (in how many images)')}
                </p>
              )}
              <ul className="dataset-tools__bars">
                {stats.per_class.map((c) => {
                  const max = Math.max(1, ...stats.per_class.map((x) => x.count));
                  return (
                    <li key={c.class_id}>
                      <span className="dataset-tools__bar-label">
                        {c.name}
                        {shapeTask && c.images !== undefined && ` (${String(c.images)} ${tr('รูป', 'img')})`}
                      </span>
                      <span
                        className="dataset-tools__bar"
                        style={{ width: `${String((c.count / max) * 100)}%` }}
                      />
                      <span>{c.count}</span>
                    </li>
                  );
                })}
              </ul>
              {stats.shapes && (
                <div data-testid="tools-shapes">
                  <p className="bt-caption">
                    {tr('กรอบ', 'Boxes')} {stats.shapes.objects.box} · Polygon {stats.shapes.objects.polygon}{' '}
                    · Mask {stats.shapes.objects.mask}
                    {stats.shapes.boxes.count > 0 &&
                      ` · ${tr('กว้าง ต่ำสุด/กลาง/สูงสุด', 'width min/median/max')} ${spread(stats.shapes.boxes.width, ' px')} · ${tr('สูง', 'height')} ${spread(stats.shapes.boxes.height, ' px')}`}
                    {stats.shapes.polygon_points &&
                      ` · ${tr('จุดต่อ Polygon', 'points per polygon')} ${spread(stats.shapes.polygon_points)}`}
                  </p>
                  {Object.values(stats.shapes.invalid).some((n) => n > 0) && (
                    <div className="bt-alert bt-alert--warning" data-testid="tools-invalid">
                      {tr('Annotation ที่ควรแก้ก่อน Train', 'Annotations to fix before Training')}:{' '}
                      {(Object.entries(stats.shapes.invalid) as [ShapeProblem, number][])
                        .filter(([, n]) => n > 0)
                        .map(([k, n]) => `${PROBLEM[k]()} ${String(n)}`)
                        .join(' · ')}
                    </div>
                  )}
                  {stats.shapes.pending_suggestions > 0 && (
                    <p className="bt-caption" data-testid="tools-pending">
                      {tr(
                        `ข้อเสนอจากโมเดลที่ยังไม่ได้ตรวจ ${String(stats.shapes.pending_suggestions)} รายการ ไม่ถูกนับและไม่ใช้ Train จนกว่าจะยอมรับ`,
                        `${String(stats.shapes.pending_suggestions)} model suggestions not checked yet: not counted or trained on until accepted`,
                      )}
                    </p>
                  )}
                </div>
              )}
              {stats.imbalance_ratio !== null && (
                <p className="bt-caption">
                  {tr('อัตราส่วน Class มากสุด / น้อยสุด', 'Largest / smallest class ratio')}:{' '}
                  {stats.imbalance_ratio}
                </p>
              )}
              {stats.warnings.some((w) => w.code === 'imbalanced') && (
                <div className="bt-alert bt-alert--warning" data-testid="tools-imbalance">
                  {tr(
                    'Class ไม่สมดุล: เพิ่มรูปของ Class ที่น้อย หรือดูผลราย Class หลัง Train',
                    'Classes are imbalanced: add pictures to the small classes, or check per-class results after training.',
                  )}
                </div>
              )}
              <p className="bt-caption" data-testid="tools-leakage">
                {stats.quality_checked
                  ? tr(
                      `กลุ่มภาพคล้ายกัน/วิดีโอเดียวกันที่ถูกแบ่งไปคนละชุด: แบ่งตามรูป ${String(stats.leakage.by_image)} กลุ่ม · แบ่งตาม Session ${String(stats.leakage.by_session)} กลุ่ม`,
                      `Groups of near-identical / same-video pictures split across sets: by image ${String(stats.leakage.by_image)} · by session ${String(stats.leakage.by_session)}`,
                    )
                  : tr(
                      'กด "ตรวจคุณภาพรูป" ก่อน เพื่อหาภาพที่คล้ายกันมากที่อาจทำให้ผลทดสอบสูงเกินจริง',
                      'Run "Check image quality" first to find near-identical pictures that could inflate test results.',
                    )}
              </p>
            </div>
          )}
        </>
      ) : (
        <>
          <h3 className="bt-h4">{tr('คุณภาพรูปและความสมดุลของ Class', 'Image quality and class balance')}</h3>
          <NotIncluded
            testId="tools-quality-locked"
            label={tr('ตรวจคุณภาพ Dataset', 'Dataset quality check')}
          />
        </>
      )}
      {hasVersions ? (
        <>
          <h3 className="bt-h4">{tr('เวอร์ชัน Dataset', 'Dataset versions')}</h3>
          <div className="dataset-tools__row">
            <input
              className="bt-input"
              placeholder={tr('ชื่อเวอร์ชัน เช่น v1', 'Version name, e.g. v1')}
              aria-label={tr('ชื่อเวอร์ชัน', 'Version name')}
              value={vName}
              maxLength={80}
              onChange={(e) => {
                setVName(e.target.value);
              }}
              data-testid="tools-version-name"
            />
            <select
              className="bt-select"
              value={splitBy}
              aria-label={tr('วิธีแบ่ง', 'Split by')}
              onChange={(e) => {
                setSplitBy(e.target.value as 'image' | 'session');
              }}
            >
              <option value="session">{tr('แบ่งตาม Session (กันข้อมูลรั่ว)', 'By session (no leakage)')}</option>
              <option value="image">{tr('แบ่งตามรูป', 'By image')}</option>
            </select>
            <button
              type="button"
              className="bt-btn bt-btn--secondary"
              disabled={readOnly || vName.trim().length === 0}
              onClick={() => void freeze()}
              data-testid="tools-freeze"
            >
              {tr('บันทึกเวอร์ชัน', 'Save version')}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              disabled={busy}
              onClick={() => void run(window.forge?.work.exportDataset(null))}
              data-testid="tools-export-current"
            >
              {tr('Export Dataset ปัจจุบัน…', 'Export current dataset…')}
            </button>
          </div>
          <p className="bt-caption" data-testid="tools-export-format">
            {shapeTask
              ? tr(
                  'Export เป็น COCO (images/ + annotations/instances_<ชุด>.json) พร้อม Class ของ Project ใช้นำเข้ากลับหรือกับเครื่องมืออื่นได้ เวอร์ชันจะใช้ Annotation ตอนที่บันทึกไว้',
                  "Exports COCO (images/ + annotations/instances_<set>.json) with the Project's Classes; it imports back here or into other tools. A version exports its annotations as they were when saved.",
                )
              : tr(
                  'Export เป็นโฟลเดอร์ <ชุด>/<Class>/<รูป> พร้อม labels.csv',
                  'Exports <set>/<Class>/<image> folders with labels.csv',
                )}
          </p>
          {(vlist?.versions ?? []).length > 0 && (
            <table className="bt-table dataset-tools__versions" data-testid="tools-versions">
              <thead>
                <tr>
                  <th>{tr('ชื่อ', 'Name')}</th>
                  <th>{tr('รูป', 'Images')}</th>
                  <th>Train / Val / Test</th>
                  <th>{tr('แบ่งตาม', 'Split')}</th>
                  <th>{tr('ใช้ Train', 'Runs')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(vlist?.versions ?? []).map((v) => (
                  <tr key={v.id}>
                    <td title={`SHA-256 ${v.sha256}`}>{v.name}</td>
                    <td>{v.images}</td>
                    <td>
                      {v.split.train ?? 0} / {v.split.val ?? 0} / {v.split.test ?? 0}
                    </td>
                    <td>{v.split_by === 'session' ? 'Session' : tr('รูป', 'Image')}</td>
                    <td>{v.runs}</td>
                    <td>
                      <button
                        type="button"
                        className="bt-btn bt-btn--ghost"
                        disabled={busy}
                        onClick={() => void run(window.forge?.work.exportDataset(v.id))}
                      >
                        Export…
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : (
        <>
          <h3 className="bt-h4">{tr('เวอร์ชัน Dataset', 'Dataset versions')}</h3>
          <NotIncluded testId="tools-versions-locked" label="Dataset Versioning" />
        </>
      )}
    </section>
  );
}
