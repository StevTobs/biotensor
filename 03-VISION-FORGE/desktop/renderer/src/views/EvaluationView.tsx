/**
 * Model Evaluation (BT-04.06): results of a training run measured on its test split (pictures never used to
 * train or pick the model). Accuracy, per-class precision / recall / F1, confusion matrix, training curves.
 * Every number comes from the run's own files; the number of test pictures is always shown.
 */
import { useCallback, useState } from 'react';
import type { ForgeResult, RunDetail, TrainingRun } from '../../../shared/ipc';
import { formatDateTime } from '../license/messages';
import { hrefFor } from '../routes';
import { call, percent, useLoad, workErrorMessage } from '../work/work';
import { EpochCharts } from './TrainingView';

const STATUS: Record<TrainingRun['status'], string> = {
  queued: 'รอคิว',
  running: 'กำลัง Train',
  paused: 'พัก',
  completed: 'เสร็จ',
  failed: 'ไม่สำเร็จ',
  cancelled: 'หยุดก่อนมีโมเดล',
};

const trainRuns = () => call('train.runs', {});

export function useRuns() {
  const { value, error } = useLoad(trainRuns);
  return { runs: value?.runs ?? null, error };
}

export function EvaluationView() {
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
        <p>ยังไม่มีผลการ Train</p>
        <a className="bt-btn bt-btn--primary" href={hrefFor('training')}>
          ไปหน้า Training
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
          <span className="bt-label">ผลการ Train</span>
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
                รอบที่ {r.id} · {r.architecture} · {STATUS[r.status]}
                {r.test_accuracy !== null ? ` · Accuracy ${percent(r.test_accuracy)}` : ''}
              </option>
            ))}
          </select>
        </label>
        {run && (
          <span className="work__summary">
            เริ่ม {formatDateTime(run.started_at)} ·{' '}
            {run.hardware?.device === 'cuda' ? `GPU ${run.hardware.gpu ?? ''}` : 'CPU'}
          </span>
        )}
      </div>

      {run?.status === 'failed' && (
        <div className="bt-alert bt-alert--danger">รอบนี้ไม่สำเร็จ ({run.error_code ?? '-'})</div>
      )}

      {ev ? (
        <>
          <section className="evaluation__kpis" aria-label="ผลบนชุด Test" data-testid="evaluation-kpis">
            {(
              [
                ['Accuracy', ev.accuracy],
                ['Precision (เฉลี่ย)', ev.macro_precision],
                ['Recall (เฉลี่ย)', ev.macro_recall],
                ['F1 (เฉลี่ย)', ev.macro_f1],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="bt-card evaluation__kpi">
                <span className="bt-overline">{k}</span>
                <strong className="bt-num">{percent(v)}</strong>
              </div>
            ))}
          </section>
          <p className="bt-caption" data-testid="evaluation-note">
            วัดบนชุด Test {ev.images} รูป ที่ไม่ได้ใช้ Train หรือเลือกโมเดล · แบ่งข้อมูล Train {detail?.split.train ?? '-'}{' '}
            / Validation {detail?.split.val ?? '-'} / Test {detail?.split.test ?? '-'}
            {ev.images < 30 ? ' · ชุด Test มีรูปน้อย ตัวเลขอาจคลาดเคลื่อนมาก ควรเพิ่มข้อมูล' : ''}
          </p>

          <div className="evaluation__grid">
            <section className="bt-card">
              <h2 className="bt-h3">ผลราย Class</h2>
              <table className="bt-table" data-testid="evaluation-per-class">
                <thead>
                  <tr>
                    <th scope="col">Class</th>
                    <th scope="col">Precision</th>
                    <th scope="col">Recall</th>
                    <th scope="col">F1</th>
                    <th scope="col">รูป Test</th>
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
              <p className="bt-caption">แถว = Class จริง · คอลัมน์ = Class ที่โมเดลทาย</p>
              <table className="bt-table evaluation__cm" data-testid="evaluation-confusion">
                <thead>
                  <tr>
                    <th scope="col">จริง \ ทาย</th>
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
        run?.status === 'completed' && <p className="bt-caption">รอบนี้ไม่มีชุด Test (ข้อมูลน้อยเกินไป)</p>
      )}

      {detail && detail.epochs.length > 0 && (
        <section className="bt-card">
          <h2 className="bt-h3">กราฟการ Train (Train / Validation)</h2>
          <EpochCharts epochs={detail.epochs} />
        </section>
      )}

      {run?.model && (
        <a className="bt-btn bt-btn--primary" href={hrefFor('export')} data-testid="evaluation-to-export">
          Export โมเดลนี้
        </a>
      )}
    </div>
  );
}
