/**
 * Model Evaluation (BT-04.06): results of a training run measured on its test split (pictures never used to
 * train or pick the model). Classification: accuracy, per-class precision / recall / F1, confusion matrix.
 * Detection / segmentation: mAP@0.5 and mAP@0.5:0.95, per-class AP, IoU (box or mask). Both: precision-recall
 * and F1-confidence curves, the test pictures with errors (false positives / negatives), training curves.
 * Every number comes from the run's own files; the number of test pictures is always shown.
 */
import { useCallback, useState } from 'react';
import {
  imageUrl,
  isDetectionEvaluation,
  type ClassificationEvaluation,
  type DetectionEvaluation,
  type EvaluationCurves,
  type ForgeResult,
  type OpenProjectInfo,
  type RunDetail,
  type TrainingRun,
} from '../../../shared/ipc';
import { formatDateTime } from '../license/messages';
import { t, useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, percent, useLoad, workErrorMessage } from '../work/work';
import { EpochCharts } from './TrainingView';
import { CompareRuns, ModelVersions, OverfitWarning, ReportButton } from './EvaluationExtras';
import { can, type LicenseContextValue } from '../license/LicenseContext';

const STATUS: Record<TrainingRun['status'], () => string> = {
  queued: () => t('รอคิว', 'Queued'),
  running: () => t('กำลัง Train', 'Training'),
  paused: () => t('พัก', 'Paused'),
  completed: () => t('เสร็จ', 'Completed'),
  failed: () => t('ไม่สำเร็จ', 'Failed'),
  cancelled: () => t('หยุดแล้ว', 'Stopped'),
  interrupted: () => t('ค้าง (โปรแกรมปิดระหว่าง Train)', 'Interrupted (the app closed during training)'),
};

/** x / y in 0..1, e.g. precision-recall. */
export function XYChart({
  points,
  label,
  xLabel,
  yLabel,
}: {
  points: [number, number][];
  label: string;
  xLabel: string;
  yLabel: string;
}) {
  const W = 260;
  const H = 180;
  const x = (v: number) => 28 + v * (W - 36);
  const y = (v: number) => H - 24 - v * (H - 32);
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${String(W)} ${String(H)}`} role="img" aria-label={label}>
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(0)} className="chart__axis" />
        <line x1={x(0)} y1={y(0)} x2={x(0)} y2={y(1)} className="chart__axis" />
        <text x={x(0.5)} y={H - 4} className="chart__label" textAnchor="middle">
          {xLabel}
        </text>
        <text
          x={6}
          y={y(0.5)}
          className="chart__label"
          transform={`rotate(-90 6 ${String(y(0.5))})`}
          textAnchor="middle"
        >
          {yLabel}
        </text>
        {points.length > 0 && (
          <polyline
            fill="none"
            stroke="#39E6B0"
            strokeWidth="2"
            points={points.map(([a, b]) => `${String(x(a))},${String(y(b))}`).join(' ')}
          />
        )}
      </svg>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function Curves({ curves }: { curves: EvaluationCurves }) {
  const tr = useT();
  const f1 = [...curves.f1_confidence].sort((a, b) => a[0] - b[0]);
  const best = curves.f1_confidence.reduce<[number, number] | null>(
    (m, p) => (!m || p[1] > m[1] ? p : m),
    null,
  );
  return (
    <section className="bt-card" data-testid="evaluation-curves">
      <h2 className="bt-h3">
        {tr('กราฟ Precision-Recall และ F1-Confidence', 'Precision-Recall and F1-Confidence curves')}
      </h2>
      <div className="training__charts">
        <XYChart points={curves.pr} label="Precision-Recall" xLabel="Recall" yLabel="Precision" />
        <XYChart points={f1} label="F1-Confidence" xLabel="Confidence" yLabel="F1" />
      </div>
      {best && (
        <p className="bt-caption" data-testid="evaluation-best-threshold">
          {tr(
            `F1 สูงสุด ${percent(best[1])} ที่ Confidence ${best[0].toFixed(2)} (ใช้เป็นค่าเริ่มต้นของ Threshold ได้)`,
            `Best F1 ${percent(best[1])} at confidence ${best[0].toFixed(2)} (a good starting threshold)`,
          )}
        </p>
      )}
    </section>
  );
}

function Errors({
  project,
  ev,
  names,
}: {
  project: OpenProjectInfo | undefined;
  ev: ClassificationEvaluation | DetectionEvaluation;
  names: string[];
}) {
  const tr = useT();
  const errors = ev.errors ?? [];
  if (errors.length === 0) return null;
  return (
    <section className="bt-card" data-testid="evaluation-errors">
      <h2 className="bt-h3">
        {tr(
          'รูป Test ที่โมเดลผิด (False Positive / False Negative)',
          'Test images the model got wrong (false positives / negatives)',
        )}
      </h2>
      <div className="evaluation__errors">
        {errors.slice(0, 24).map((e) => (
          <figure key={e.index} className="evaluation__error">
            {project && e.image_id !== undefined && (
              <img src={imageUrl(project.id, e.image_id, 'thumb')} alt="" loading="lazy" />
            )}
            <figcaption className="bt-caption">
              {'fp' in e
                ? `FP ${String(e.fp)} · FN ${String(e.fn)}`
                : tr(
                    `จริง ${names[e.true] ?? '?'} · ทาย ${names[e.pred] ?? '?'} (${percent(e.score)})`,
                    `Actual ${names[e.true] ?? '?'} · Predicted ${names[e.pred] ?? '?'} (${percent(e.score)})`,
                  )}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

/** B-10: rows true class + background, columns predicted class + missed (see the caption for the rules). */
function DetectionConfusion({ ev, names }: { ev: DetectionEvaluation; names: string[] }) {
  const tr = useT();
  const m = ev.confusion_matrix;
  if (!m || m.length !== names.length + 1) return null;
  const bg = names.length;
  const label = (i: number) => names[i] ?? `#${String(i)}`;
  return (
    <section className="bt-card">
      <h2 className="bt-h3">Confusion Matrix</h2>
      <p className="bt-caption" data-testid="evaluation-detection-confusion-rule">
        {tr(
          `แถว = Class จริง · คอลัมน์ = Class ที่โมเดลทาย · นับเฉพาะผลที่ Confidence ≥ ${ev.score_threshold.toFixed(2)} และ ${ev.iou_kind === 'mask' ? 'Mask' : 'กรอบ'} ซ้อนกับวัตถุ IoU ≥ ${(ev.iou_threshold ?? 0.5).toFixed(2)} · จับคู่ Class เดียวกันก่อน แล้วจึงจับคู่ต่าง Class (Class ผิด) โดยแต่ละผลและแต่ละวัตถุใช้ได้ครั้งเดียว · แถว "พื้นหลัง" = ทายว่ามีวัตถุแต่ไม่มีจริง · คอลัมน์ "ไม่พบ" = วัตถุที่โมเดลหาไม่เจอ`,
          `Rows = actual Class · Columns = predicted Class · counts results with confidence ≥ ${ev.score_threshold.toFixed(2)} whose ${ev.iou_kind === 'mask' ? 'mask' : 'box'} overlaps an object with IoU ≥ ${(ev.iou_threshold ?? 0.5).toFixed(2)} · same-Class matches first, then across Classes (wrong Class); each result and each object is used once · "Background" row = an object predicted where there is none · "Missed" column = objects the model did not find`,
        )}
      </p>
      <table className="bt-table evaluation__cm" data-testid="evaluation-detection-confusion">
        <thead>
          <tr>
            <th scope="col">{tr('จริง \\ ทาย', 'Actual \\ Predicted')}</th>
            {names.map((n) => (
              <th key={n} scope="col">
                {n}
              </th>
            ))}
            <th scope="col">{tr('ไม่พบ', 'Missed')}</th>
          </tr>
        </thead>
        <tbody>
          {m.map((row, i) => {
            const sum = row.reduce((a, b) => a + b, 0) || 1;
            return (
              <tr key={i}>
                <th scope="row">{i === bg ? tr('พื้นหลัง', 'Background') : label(i)}</th>
                {row.map((v, j) =>
                  i === bg && j === bg ? (
                    <td key={j} className="bt-num">
                      —
                    </td>
                  ) : (
                    <td
                      key={j}
                      className={`bt-num ${i === j ? 'is-diag' : v ? 'is-miss' : ''}`}
                      style={{ ['--cm' as string]: String(v / sum) }}
                    >
                      {v}
                    </td>
                  ),
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function DetectionResults({ ev, names }: { ev: DetectionEvaluation; names: string[] }) {
  const tr = useT();
  const hasDice = ev.iou_kind === 'mask' && ev.dice !== undefined;
  const kpis: [string, number | null][] = [
    ['mAP@0.5', ev.map50],
    ['mAP@0.5:0.95', ev.map],
    ['Precision', ev.precision],
    ['Recall', ev.recall],
    ['F1', ev.f1],
    [ev.iou_kind === 'mask' ? 'Mask IoU' : 'IoU', ev.mean_iou],
  ];
  if (hasDice) kpis.push(['Dice', ev.dice ?? null]);
  return (
    <>
      <section
        className="evaluation__kpis"
        aria-label={tr('ผลบนชุด Test', 'Results on the Test set')}
        data-testid="evaluation-kpis"
      >
        {kpis.map(([k, v]) => (
          <div
            key={k}
            className="bt-card evaluation__kpi"
            data-testid={k === 'Dice' ? 'evaluation-dice' : undefined}
          >
            <span className="bt-overline">{k}</span>
            <strong className="bt-num">{v === null ? '—' : percent(v)}</strong>
          </div>
        ))}
      </section>
      <p className="bt-caption">
        {tr(
          `Precision / Recall / F1 ที่ Confidence ≥ ${ev.score_threshold.toFixed(2)} และ IoU ≥ 0.5 · IoU เฉลี่ยของวัตถุที่ตรวจถูก (${ev.iou_kind === 'mask' ? 'Mask' : 'กรอบ'})${hasDice ? ` · Dice = ความทับซ้อนระดับพิกเซลของ Mask ที่ทายกับ Mask จริงทั้งชุด Test (นับวัตถุที่หาไม่เจอและที่ทายเกินด้วย) เฉลี่ยทุก Class ที่มีวัตถุ${typeof ev.matched_dice === 'number' ? ` · Dice เฉลี่ยของวัตถุที่ตรวจถูก ${percent(ev.matched_dice)}` : ''}` : ''} · ${String(ev.objects)} วัตถุใน Test`,
          `Precision / Recall / F1 at confidence ≥ ${ev.score_threshold.toFixed(2)} and IoU ≥ 0.5 · mean IoU of correct detections (${ev.iou_kind})${hasDice ? ` · Dice = pixel overlap of predicted and true masks over the whole Test set (missed and extra objects count too), mean of the Classes with objects${typeof ev.matched_dice === 'number' ? ` · mean Dice of correct detections ${percent(ev.matched_dice)}` : ''}` : ''} · ${String(ev.objects)} objects in Test`,
        )}
      </p>
      <section className="bt-card">
        <h2 className="bt-h3">{tr('ผลราย Class', 'Results per Class')}</h2>
        <table className="bt-table" data-testid="evaluation-per-class">
          <thead>
            <tr>
              <th scope="col">Class</th>
              <th scope="col">AP@0.5</th>
              <th scope="col">AP@0.5:0.95</th>
              <th scope="col">Precision</th>
              <th scope="col">Recall</th>
              <th scope="col">F1</th>
              {hasDice && <th scope="col">Dice</th>}
              <th scope="col">TP / FP / FN</th>
              <th scope="col">{tr('วัตถุ Test', 'Test objects')}</th>
            </tr>
          </thead>
          <tbody>
            {ev.per_class.map((m, i) => (
              <tr key={names[i] ?? i}>
                <th scope="row">{names[i] ?? `#${String(i)}`}</th>
                <td className="bt-num">{percent(m.ap50)}</td>
                <td className="bt-num">{percent(m.ap)}</td>
                <td className="bt-num">{percent(m.precision)}</td>
                <td className="bt-num">{percent(m.recall)}</td>
                <td className="bt-num">{percent(m.f1)}</td>
                {hasDice && <td className="bt-num">{typeof m.dice === 'number' ? percent(m.dice) : '—'}</td>}
                <td className="bt-num">
                  {m.tp} / {m.fp} / {m.fn}
                </td>
                <td className="bt-num">{m.support}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <DetectionConfusion ev={ev} names={names} />
    </>
  );
}

const trainRuns = () => call('train.runs', {});

export function useRuns() {
  const { value, error } = useLoad(trainRuns);
  return { runs: value?.runs ?? null, error };
}

export function EvaluationView({
  project,
  license = null,
}: {
  project?: OpenProjectInfo;
  license?: LicenseContextValue | null;
}) {
  const status = license?.status ?? null;
  const tr = useT();
  const { runs, error } = useRuns();
  const [picked, setPicked] = useState<number | null>(null);
  const runId = picked ?? (runs?.find((r) => r.status === 'completed') ?? runs?.[0])?.id ?? null;
  const loadDetail = useCallback(
    () =>
      runId === null
        ? Promise.resolve<ForgeResult<RunDetail | null>>({ ok: true, value: null })
        : call('train.run', { run_id: runId }),
    [runId],
  );
  const { value: loaded } = useLoad<RunDetail | null>(loadDetail);
  const detail = loaded && loaded.run_id === runId ? loaded : null;

  if (error)
    return (
      <div className="bt-alert bt-alert--danger" role="alert">
        {workErrorMessage(error)}
      </div>
    );
  if (runs && runs.length === 0)
    return (
      <section className="bt-empty" data-testid="evaluation-empty">
        <p>{tr('ยังไม่มีผลการ Train', 'No Training results yet')}</p>
        <a className="bt-btn bt-btn--primary" href={hrefFor('training')}>
          {tr('ไปหน้า Training', 'Go to Training')}
        </a>
      </section>
    );

  const run = runs?.find((r) => r.id === runId) ?? null;
  const ev = detail?.evaluation ?? null;
  const names = detail?.classes?.map((c) => c.name) ?? [];

  return (
    <div className="work evaluation" data-testid="evaluation-view">
      <div className="work__toolbar">
        <label className="bt-field evaluation__run">
          <span className="bt-label">{tr('ผลการ Train', 'Training run')}</span>
          <select
            className="bt-select"
            value={runId ?? ''}
            onChange={(e) => {
              setPicked(Number(e.target.value));
            }}
            data-testid="evaluation-run"
          >
            {runs?.map((r) => (
              <option key={r.id} value={r.id}>
                {tr('รอบที่', 'Run')} {r.id} · {r.architecture} · {STATUS[r.status]()}
                {r.test_accuracy !== null ? ` · Accuracy ${percent(r.test_accuracy)}` : ''}
                {r.test_map50 !== null && r.test_map50 !== undefined
                  ? ` · mAP@0.5 ${percent(r.test_map50)}`
                  : ''}
              </option>
            ))}
          </select>
        </label>
        {run && (
          <span className="work__summary">
            {tr('เริ่ม', 'Started')} {formatDateTime(run.started_at)} ·{' '}
            {run.hardware?.device === 'cuda' ? `GPU ${run.hardware.gpu ?? ''}` : 'CPU'}
          </span>
        )}
      </div>

      {run?.status === 'failed' && (
        <div className="bt-alert bt-alert--danger">
          {tr('รอบนี้ไม่สำเร็จ', 'This run failed')} ({run.error_code ?? '-'})
        </div>
      )}

      {ev && isDetectionEvaluation(ev) ? (
        <>
          <DetectionResults ev={ev} names={names} />
          <Curves curves={ev.curves} />
          <Errors project={project} ev={ev} names={names} />
        </>
      ) : ev ? (
        <>
          <section
            className="evaluation__kpis"
            aria-label={tr('ผลบนชุด Test', 'Results on the Test set')}
            data-testid="evaluation-kpis"
          >
            {(
              [
                ['Accuracy', ev.accuracy],
                [tr('Precision (เฉลี่ย)', 'Precision (mean)'), ev.macro_precision],
                [tr('Recall (เฉลี่ย)', 'Recall (mean)'), ev.macro_recall],
                [tr('F1 (เฉลี่ย)', 'F1 (mean)'), ev.macro_f1],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="bt-card evaluation__kpi">
                <span className="bt-overline">{k}</span>
                <strong className="bt-num">{percent(v)}</strong>
              </div>
            ))}
          </section>
          <p className="bt-caption" data-testid="evaluation-note">
            {tr(
              `วัดบนชุด Test ${String(ev.images)} รูป ที่ไม่ได้ใช้ Train หรือเลือกโมเดล · แบ่งข้อมูล Train`,
              `Measured on ${String(ev.images)} Test images not used to train or pick the model · Split: Train`,
            )}{' '}
            {detail?.split.train ?? '-'} / Validation {detail?.split.val ?? '-'} / Test{' '}
            {detail?.split.test ?? '-'}
            {ev.images < 30
              ? tr(
                  ' · ชุด Test มีรูปน้อย ตัวเลขอาจคลาดเคลื่อนมาก ควรเพิ่มข้อมูล',
                  ' · The Test set is small, so these numbers may be far off. Add more data.',
                )
              : ''}
          </p>

          <div className="evaluation__grid">
            <section className="bt-card">
              <h2 className="bt-h3">{tr('ผลราย Class', 'Results per Class')}</h2>
              <table className="bt-table" data-testid="evaluation-per-class">
                <thead>
                  <tr>
                    <th scope="col">Class</th>
                    <th scope="col">Precision</th>
                    <th scope="col">Recall</th>
                    <th scope="col">F1</th>
                    <th scope="col">{tr('รูป Test', 'Test images')}</th>
                  </tr>
                </thead>
                <tbody>
                  {ev.per_class.map((m, i) => (
                    <tr key={names[i] ?? i}>
                      <th scope="row">{names[i] ?? `#${String(i)}`}</th>
                      <td className="bt-num">{percent(m.precision)}</td>
                      <td className="bt-num">{percent(m.recall)}</td>
                      <td className="bt-num">{percent(m.f1)}</td>
                      <td className="bt-num">{m.support}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="bt-card">
              <h2 className="bt-h3">Confusion Matrix</h2>
              <p className="bt-caption">
                {tr(
                  'แถว = Class จริง · คอลัมน์ = Class ที่โมเดลทาย',
                  'Rows = actual Class · Columns = predicted Class',
                )}
              </p>
              <table className="bt-table evaluation__cm" data-testid="evaluation-confusion">
                <thead>
                  <tr>
                    <th scope="col">{tr('จริง \\ ทาย', 'Actual \\ Predicted')}</th>
                    {names.map((n) => (
                      <th key={n} scope="col">
                        {n}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ev.confusion.map((row, i) => {
                    const sum = row.reduce((a, b) => a + b, 0) || 1;
                    return (
                      <tr key={names[i] ?? i}>
                        <th scope="row">{names[i] ?? `#${String(i)}`}</th>
                        {row.map((v, j) => (
                          <td
                            key={j}
                            className={`bt-num ${i === j ? 'is-diag' : v ? 'is-miss' : ''}`}
                            style={{ ['--cm' as string]: String(v / sum) }}
                          >
                            {v}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          </div>
          {ev.curves && <Curves curves={ev.curves} />}
          <Errors project={project} ev={ev} names={names} />
        </>
      ) : (
        run?.status === 'completed' && (
          <p className="bt-caption">
            {tr('รอบนี้ไม่มีชุด Test (ข้อมูลน้อยเกินไป)', 'This run has no Test set (too little data)')}
          </p>
        )
      )}

      {detail && <OverfitWarning epochs={detail.epochs} />}

      {detail && detail.epochs.length > 0 && (
        <section className="bt-card">
          <h2 className="bt-h3">
            {tr('กราฟการ Train (Train / Validation)', 'Training curves (Train / Validation)')}
          </h2>
          <EpochCharts epochs={detail.epochs} />
        </section>
      )}

      {runs && (
        <CompareRuns
          runs={runs}
          allowed={can(status, 'forge.eval.compare_models')}
          detection={project ? project.task !== 'classification' : !!ev && isDetectionEvaluation(ev)}
        />
      )}
      {runs && (
        <ModelVersions
          runs={runs}
          detection={project ? project.task !== 'classification' : !!ev && isDetectionEvaluation(ev)}
        />
      )}

      <div className="annotate__nav">
        {run?.model && (
          <a className="bt-btn bt-btn--primary" href={hrefFor('export')} data-testid="evaluation-to-export">
            {tr('Export โมเดลนี้', 'Export this model')}
          </a>
        )}
        {run?.status === 'completed' && ev && (
          <ReportButton runId={run.id} allowed={can(status, 'forge.eval.pdf_report')} />
        )}
      </div>
    </div>
  );
}
