/**
 * Model Evaluation (BT-04.06): results of a training run measured on its test split (pictures never used to
 * train or pick the model). Accuracy, per-class precision / recall / F1, confusion matrix, training curves.
 * Every number comes from the run's own files; the number of test pictures is always shown.
 */
import { useCallback, useState } from 'react';
import type { ForgeResult, RunDetail, TrainingRun } from '../../../shared/ipc';
import { formatDateTime } from '../license/messages';
import { t, useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, percent, useLoad, workErrorMessage } from '../work/work';
import { EpochCharts } from './TrainingView';

const STATUS: Record<TrainingRun['status'], () => string> = {
  queued: () => t('รอคิว', 'Queued'),
  running: () => t('กำลัง Train', 'Training'),
  paused: () => t('พัก', 'Paused'),
  completed: () => t('เสร็จ', 'Completed'),
  failed: () => t('ไม่สำเร็จ', 'Failed'),
  cancelled: () => t('หยุดก่อนมีโมเดล', 'Stopped before a model was saved'),
};

const trainRuns = () => call('train.runs', {});

export function useRuns() {
  const { value, error } = useLoad(trainRuns);
  return { runs: value?.runs ?? null, error };
}

export function EvaluationView() {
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

      {ev ? (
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
        </>
      ) : (
        run?.status === 'completed' && (
          <p className="bt-caption">
            {tr('รอบนี้ไม่มีชุด Test (ข้อมูลน้อยเกินไป)', 'This run has no Test set (too little data)')}
          </p>
        )
      )}

      {detail && detail.epochs.length > 0 && (
        <section className="bt-card">
          <h2 className="bt-h3">
            {tr('กราฟการ Train (Train / Validation)', 'Training curves (Train / Validation)')}
          </h2>
          <EpochCharts epochs={detail.epochs} />
        </section>
      )}

      {run?.model && (
        <a className="bt-btn bt-btn--primary" href={hrefFor('export')} data-testid="evaluation-to-export">
          {tr('Export โมเดลนี้', 'Export this model')}
        </a>
      )}
    </div>
  );
}
