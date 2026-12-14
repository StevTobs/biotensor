/**
 * BT-04.06.09 Overfitting Detection, .14 Compare Models, .15 Model Versioning, .16 Export Evaluation Report PDF.
 */
import { useState } from 'react';
import type { EpochMetrics, ForgeError, TrainingRun } from '../../../shared/ipc';
import { formatDateTime } from '../license/messages';
import { useT } from '../i18n';
import { percent, workErrorMessage } from '../work/work';

export interface OverfitCheck {
  /** true when the validation result got clearly worse after its best epoch while training kept improving */
  overfitting: boolean;
  bestEpoch: number | null;
  lastEpoch: number | null;
  /** best minus last validation score (0-1) */
  drop: number;
  /** train accuracy minus validation accuracy at the last epoch (classification only) */
  gap: number | null;
}

const DROP_LIMIT = 0.05;
const GAP_LIMIT = 0.15;
const MIN_EPOCHS_AFTER_BEST = 3;

/**
 * Overfitting signs from the epoch history: the validation score (accuracy or mAP@0.5) peaked and then fell by
 * more than 5 points for at least 3 epochs while the training loss kept going down, or (classification) the train
 * accuracy is more than 15 points above the validation accuracy.
 */
export function checkOverfitting(epochs: EpochMetrics[]): OverfitCheck {
  const key: keyof EpochMetrics | null = epochs.some((e) => typeof e.val_map50 === 'number')
    ? 'val_map50'
    : epochs.some((e) => typeof e.val_accuracy === 'number')
      ? 'val_accuracy'
      : null;
  const none: OverfitCheck = { overfitting: false, bestEpoch: null, lastEpoch: null, drop: 0, gap: null };
  if (!key || epochs.length < 2) return none;
  const scored = epochs.filter((e) => typeof e[key] === 'number');
  if (scored.length < 2) return none;
  let best = scored[0] as EpochMetrics;
  for (const e of scored) if ((e[key] as number) > (best[key] as number)) best = e;
  const last = scored[scored.length - 1] as EpochMetrics;
  const drop = (best[key] as number) - (last[key] as number);
  const lossFell =
    typeof last.train_loss === 'number' &&
    typeof best.train_loss === 'number' &&
    last.train_loss < best.train_loss;
  const gap =
    typeof last.train_accuracy === 'number' && typeof last.val_accuracy === 'number'
      ? last.train_accuracy - last.val_accuracy
      : null;
  const late = last.epoch - best.epoch >= MIN_EPOCHS_AFTER_BEST;
  return {
    overfitting: (drop > DROP_LIMIT && late && lossFell) || (gap !== null && gap > GAP_LIMIT),
    bestEpoch: best.epoch,
    lastEpoch: last.epoch,
    drop,
    gap,
  };
}

export function OverfitWarning({ epochs }: { epochs: EpochMetrics[] }) {
  const tr = useT();
  const c = checkOverfitting(epochs);
  if (!c.overfitting) return null;
  return (
    <div className="bt-alert bt-alert--warning" role="status" data-testid="evaluation-overfitting">
      <strong>{tr('พบสัญญาณ Overfitting', 'Signs of overfitting')}</strong>{' '}
      {c.gap !== null && c.gap > GAP_LIMIT
        ? tr(
            `ผลบนชุด Train สูงกว่าชุด Validation ${percent(c.gap)} (โมเดลจำข้อมูล Train มากกว่าเรียนรู้)`,
            `Train results are ${percent(c.gap)} above Validation (the model memorises rather than generalises)`,
          )
        : tr(
            `ผล Validation ดีที่สุดที่ Epoch ${String(c.bestEpoch)} แล้วลดลง ${percent(c.drop)} จนถึง Epoch ${String(c.lastEpoch)}`,
            `Validation peaked at epoch ${String(c.bestEpoch)} and fell ${percent(c.drop)} by epoch ${String(c.lastEpoch)}`,
          )}
      {' · '}
      {tr(
        'โปรแกรมเก็บโมเดลจาก Epoch ที่ดีที่สุดไว้แล้ว · แนะนำ: เพิ่มรูป, เปิด Data Augmentation, ลด Epochs หรือใช้ Early Stopping',
        'The best epoch is the one kept · Suggested: add pictures, turn on data augmentation, fewer epochs or early stopping',
      )}
    </div>
  );
}

type MetricRow = [string, (r: TrainingRun) => number | null | undefined];

function metricRows(detection: boolean): MetricRow[] {
  const m = (k: string) => (r: TrainingRun) => r.test_metrics?.[k] ?? null;
  return detection
    ? [
        ['mAP@0.5', m('map50')],
        ['mAP@0.5:0.95', m('map')],
        ['Precision', m('precision')],
        ['Recall', m('recall')],
        ['F1', m('f1')],
        ['IoU', m('mean_iou')],
      ]
    : [
        ['Accuracy', m('accuracy')],
        ['Precision', m('macro_precision')],
        ['Recall', m('macro_recall')],
        ['F1', m('macro_f1')],
      ];
}

export function CompareRuns({
  runs,
  allowed,
  detection,
}: {
  runs: TrainingRun[];
  allowed: boolean;
  detection: boolean;
}) {
  const tr = useT();
  const done = runs.filter((r) => r.status === 'completed' && r.test_metrics);
  const [picked, setPicked] = useState<number[]>(() => done.slice(0, 2).map((r) => r.id));
  if (done.length < 2) return null;
  if (!allowed)
    return (
      <section className="bt-card" data-testid="compare-locked">
        <p className="bt-caption">
          {tr(
            'เปรียบเทียบโมเดลหลายรอบ (Compare Models) มีใน Vision Forge Professional',
            'Comparing models is in Vision Forge Professional',
          )}
        </p>
      </section>
    );
  const chosen = done.filter((r) => picked.includes(r.id));
  const rows = metricRows(detection);
  return (
    <section className="bt-card" aria-labelledby="compare-title" data-testid="compare-runs">
      <h2 id="compare-title" className="bt-h3">
        {tr('เปรียบเทียบโมเดล (ชุด Test)', 'Compare models (Test set)')}
      </h2>
      <div className="compare__pick">
        {done.slice(0, 12).map((r) => (
          <label key={r.id} className="bt-check">
            <input
              type="checkbox"
              checked={picked.includes(r.id)}
              disabled={!picked.includes(r.id) && picked.length >= 4}
              onChange={(e) => {
                setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id));
              }}
              data-testid={`compare-pick-${String(r.id)}`}
            />
            {tr('รอบที่', 'Run')} {r.id}
          </label>
        ))}
      </div>
      {chosen.length >= 2 && (
        <table className="bt-table" data-testid="compare-table">
          <thead>
            <tr>
              <th scope="col">{tr('รายการ', 'Item')}</th>
              {chosen.map((r) => (
                <th key={r.id} scope="col">
                  {tr('รอบที่', 'Run')} {r.id}
                  {r.model?.version ? ` · v${String(r.model.version)}` : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, get]) => {
              const values = chosen.map(get);
              const best = Math.max(...values.map((v) => (typeof v === 'number' ? v : -1)));
              return (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  {chosen.map((r, i) => {
                    const v = values[i];
                    return (
                      <td
                        key={r.id}
                        className={`bt-num${typeof v === 'number' && v === best ? ' compare__best' : ''}`}
                      >
                        {typeof v === 'number' ? percent(v) : '-'}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            <tr>
              <th scope="row">{tr('สถาปัตยกรรม', 'Architecture')}</th>
              {chosen.map((r) => (
                <td key={r.id}>{r.architecture}</td>
              ))}
            </tr>
            <tr>
              <th scope="row">Dataset</th>
              {chosen.map((r) => (
                <td key={r.id}>{r.dataset_version?.name ?? '-'}</td>
              ))}
            </tr>
            <tr>
              <th scope="row">Epochs · {tr('ขนาดภาพ', 'Image size')}</th>
              {chosen.map((r) => (
                <td key={r.id}>
                  {String(r.config.epochs)} · {String(r.config.image_size)}px
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      )}
      <p className="bt-caption">
        {tr(
          'เทียบกันได้ตรงที่สุดเมื่อใช้ Dataset version เดียวกัน (ชุด Test เดียวกัน) · ตัวหนา = ดีที่สุดในแถว',
          'Most comparable when runs share a dataset version (same Test set) · bold = best in the row',
        )}
      </p>
    </section>
  );
}

export function ModelVersions({ runs, detection }: { runs: TrainingRun[]; detection: boolean }) {
  const tr = useT();
  const models = runs
    .filter((r) => r.model)
    .sort((a, b) => (b.model?.version ?? 0) - (a.model?.version ?? 0));
  if (models.length === 0) return null;
  return (
    <section className="bt-card" aria-labelledby="versions-title" data-testid="model-versions">
      <h2 id="versions-title" className="bt-h3">
        {tr('เวอร์ชันโมเดล', 'Model versions')}
      </h2>
      <table className="bt-table">
        <thead>
          <tr>
            <th scope="col">{tr('เวอร์ชัน', 'Version')}</th>
            <th scope="col">{tr('ชื่อ', 'Name')}</th>
            <th scope="col">{tr('รอบ Train', 'Run')}</th>
            <th scope="col">Dataset</th>
            <th scope="col">{detection ? 'mAP@0.5' : 'Accuracy'}</th>
            <th scope="col">{tr('สร้างเมื่อ', 'Created')}</th>
            <th scope="col">SHA-256</th>
          </tr>
        </thead>
        <tbody>
          {models.map((r) => (
            <tr key={r.id}>
              <th scope="row">v{String(r.model?.version ?? '?')}</th>
              <td className="bt-mono">{r.model?.name}</td>
              <td>{r.id}</td>
              <td>{r.dataset_version?.name ?? '-'}</td>
              <td className="bt-num">{percent(detection ? r.test_map50 : r.test_accuracy)}</td>
              <td>{formatDateTime(r.model?.created_at ?? r.ended_at)}</td>
              <td className="bt-mono">{r.model?.sha256 ?? '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="bt-caption">
        {tr(
          'ทุกรอบ Train เก็บโมเดลเป็นเวอร์ชันใหม่ ไม่เขียนทับของเดิม · SHA-256 ใช้ยืนยันว่าไฟล์โมเดลไม่ถูกแก้ไข',
          'Every training run keeps its model as a new version; nothing is overwritten · SHA-256 proves the model file is unchanged',
        )}
      </p>
    </section>
  );
}

export function ReportButton({ runId, allowed }: { runId: number; allowed: boolean }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  if (!allowed) return null;
  const save = async () => {
    setBusy(true);
    setNote(null);
    setError(null);
    const res = await window.forge?.work.reportPdf(runId);
    setBusy(false);
    if (!res) return;
    if (res.ok) setNote(tr(`บันทึกรายงานแล้ว: ${res.value.file}`, `Report saved: ${res.value.file}`));
    else setError(res.error);
  };
  return (
    <>
      <button
        type="button"
        className="bt-btn bt-btn--secondary"
        disabled={busy}
        onClick={() => void save()}
        data-testid="evaluation-pdf"
      >
        {busy ? tr('กำลังสร้าง PDF…', 'Creating PDF…') : tr('Export รายงาน PDF', 'Export PDF report')}
      </button>
      {note && (
        <span className="bt-caption" role="status" data-testid="evaluation-pdf-note">
          {note}
        </span>
      )}
      {error && (
        <span className="bt-caption" role="alert">
          {workErrorMessage(error)}
        </span>
      )}
    </>
  );
}
