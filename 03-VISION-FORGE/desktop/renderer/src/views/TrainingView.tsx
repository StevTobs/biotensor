/**
 * Training (BT-04.05) for Image Classification.
 *
 * Beginner Mode: pick a model and a length; batch size, learning rate and image size are chosen automatically
 * from the machine (GPU / CPU). Advanced Mode (only with `forge.training.advanced_mode`) shows those settings.
 * Progress, loss and accuracy per epoch are live; Stop keeps the best model so far.
 * The test split is never used during training: results appear on the Evaluation page.
 */
import { useState } from 'react';
import type { EpochMetrics, ForgeError, OpenProjectInfo, TrainConfig } from '../../../shared/ipc';
import { can, type LicenseContextValue } from '../license/LicenseContext';
import { readOnlyMessage } from '../project/project';
import { hrefFor } from '../routes';
import { call, formatDuration, percent, useJob, useLoad, workErrorMessage } from '../work/work';

const LENGTHS = [
  { epochs: 10, label: 'เร็ว', note: '10 รอบ' },
  { epochs: 20, label: 'มาตรฐาน', note: '20 รอบ (แนะนำ)' },
  { epochs: 40, label: 'ละเอียด', note: '40 รอบ' },
] as const;

interface TrainDetail {
  run_id?: number;
  phase?: string;
  epoch?: number;
  total_epochs?: number;
  eta_seconds?: number | null;
  batch_size?: number;
  oom?: boolean;
  hardware?: { device?: string; gpu?: string | null };
  split?: Record<string, number>;
  epochs?: EpochMetrics[];
  early_stop_epoch?: number;
}

export function LineChart({
  series,
  max,
  label,
}: {
  series: { name: string; color: string; values: number[] }[];
  max?: number;
  label: string;
}) {
  const W = 320;
  const H = 140;
  const n = Math.max(...series.map((s) => s.values.length), 2);
  const top = max ?? Math.max(...series.flatMap((s) => s.values), 1e-9);
  const x = (i: number) => 8 + (i * (W - 16)) / (n - 1);
  const y = (v: number) => H - 8 - (Math.min(v, top) / top) * (H - 16);
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${String(W)} ${String(H)}`} role="img" aria-label={label}>
        <line x1="8" y1={H - 8} x2={W - 8} y2={H - 8} className="chart__axis" />
        {series.map((s) =>
          s.values.length > 0 ? (
            <polyline
              key={s.name}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              points={s.values.map((v, i) => `${String(x(i))},${String(y(v))}`).join(' ')}
            />
          ) : null,
        )}
      </svg>
      <figcaption>
        {label}:{' '}
        {series.map((s) => (
          <span key={s.name} className="chart__key">
            <span className="dataset__swatch" style={{ background: s.color }} aria-hidden="true" /> {s.name}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

export function EpochCharts({ epochs }: { epochs: EpochMetrics[] }) {
  if (epochs.length === 0) return null;
  return (
    <div className="training__charts">
      <LineChart
        label="Accuracy"
        max={1}
        series={[
          { name: 'Train', color: '#4C8DFF', values: epochs.map((e) => e.train_accuracy) },
          { name: 'Validation', color: '#39E6B0', values: epochs.map((e) => e.val_accuracy) },
        ]}
      />
      <LineChart
        label="Loss"
        series={[
          { name: 'Train', color: '#4C8DFF', values: epochs.map((e) => e.train_loss) },
          { name: 'Validation', color: '#FFB547', values: epochs.map((e) => e.val_loss) },
        ]}
      />
    </div>
  );
}

const trainOptions = () => call('train.options', {});
const trainRuns = () => call('train.runs', {});

export function TrainingView({
  project,
  license,
}: {
  project: OpenProjectInfo;
  license: LicenseContextValue | null;
}) {
  const advancedAllowed = can(license?.status ?? null, 'forge.training.advanced_mode');
  const { value: options, error: optionsError } = useLoad(trainOptions);
  const { value: runsNow } = useLoad(trainRuns);
  const [overrides, setOverrides] = useState<Partial<TrainConfig>>({});
  const [advanced, setAdvanced] = useState(false);
  const [startedJob, setStartedJob] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [starting, setStarting] = useState(false);
  const config: Partial<TrainConfig> = { ...(options?.defaults ?? {}), device: 'auto', ...overrides };
  const setConfig = (next: Partial<TrainConfig>) => {
    setOverrides(next);
  };

  // A run started before the page opened (or before a UI reload) is followed too.
  const jobId = startedJob ?? runsNow?.running_job ?? null;
  const job = useJob(jobId);
  const detail = (job?.detail ?? {}) as TrainDetail;
  const running = job?.status === 'running';

  const start = async () => {
    setStarting(true);
    setError(null);
    const params: Partial<TrainConfig> = {};
    if (config.architecture) params.architecture = config.architecture;
    if (config.epochs) params.epochs = config.epochs;
    if (advanced && advancedAllowed) {
      const { batch_size, learning_rate, image_size, device } = config;
      Object.assign(params, { batch_size, learning_rate, image_size, device });
    }
    const res = await call('train.start', params);
    setStarting(false);
    if (res.ok) setStartedJob(res.value.job_id);
    else setError(res.error);
  };

  const epochs = detail.epochs ?? [];
  const last = epochs[epochs.length - 1];
  const hw = detail.hardware;

  return (
    <div className="work training" data-testid="training-view">
      {project.read_only && (
        <div className="bt-alert bt-alert--warning" role="status">
          {readOnlyMessage(project.read_only_reason)}
        </div>
      )}
      {(error ?? optionsError) && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="training-error">
          {workErrorMessage((error ?? optionsError) as ForgeError)}
        </div>
      )}

      <section className="bt-card training__setup" aria-labelledby="train-setup">
        <h2 id="train-setup" className="bt-h3">
          ตั้งค่าการ Train
        </h2>
        {!options ? (
          <p className="bt-caption">กำลังตรวจ AI Engine และฮาร์ดแวร์… (ครั้งแรกอาจใช้เวลาหลายวินาที)</p>
        ) : !options.available ? (
          <div className="bt-alert bt-alert--warning" data-testid="training-unavailable">
            AI Engine ยังไม่พร้อมบนเครื่องนี้ ({options.reason === 'not_installed' ? 'ยังไม่ได้ติดตั้ง' : 'ตรวจไม่ผ่าน'})
            {options.reason === 'not_installed' && ' · ติดตั้งได้ที่หน้า Home ส่วน "สถานะระบบ"'}
          </div>
        ) : (
          <>
            <p data-testid="training-device">
              อุปกรณ์:{' '}
              <strong>
                {options.device === 'cuda' ? `GPU ${options.gpu ?? ''}` : 'CPU (ไม่พบ GPU ที่ใช้ได้ จะช้ากว่า)'}
              </strong>
              {options.torch && <span className="bt-caption"> · PyTorch {options.torch}</span>}
            </p>
            <div className="bt-field">
              <span className="bt-label">โมเดล</span>
              <div className="training__choices" role="radiogroup" aria-label="โมเดล">
                {options.architectures?.map((a) => (
                  <label
                    key={a.name}
                    className={`training__choice${config.architecture === a.name ? ' is-active' : ''}`}
                  >
                    <input
                      type="radio"
                      name="arch"
                      checked={config.architecture === a.name}
                      onChange={() => {
                        setConfig({ ...config, architecture: a.name });
                      }}
                    />
                    <strong>{a.label}</strong>
                    <span className="bt-caption">{a.description}</span>
                    {options.pretrained?.[a.name] === false && (
                      <span className="bt-badge bt-badge--warning">ไม่มีน้ำหนักตั้งต้น</span>
                    )}
                  </label>
                ))}
              </div>
            </div>
            <div className="bt-field">
              <span className="bt-label">ความยาวการ Train</span>
              <div className="training__choices" role="radiogroup" aria-label="ความยาวการ Train">
                {LENGTHS.map((l) => (
                  <label
                    key={l.epochs}
                    className={`training__choice${config.epochs === l.epochs ? ' is-active' : ''}`}
                  >
                    <input
                      type="radio"
                      name="length"
                      checked={config.epochs === l.epochs}
                      onChange={() => {
                        setConfig({ ...config, epochs: l.epochs });
                      }}
                    />
                    <strong>{l.label}</strong>
                    <span className="bt-caption">{l.note} · หยุดเองเมื่อไม่ดีขึ้น</span>
                  </label>
                ))}
              </div>
            </div>
            {advancedAllowed ? (
              <details
                className="training__advanced"
                open={advanced}
                onToggle={(e) => {
                  setAdvanced(e.currentTarget.open);
                }}
              >
                <summary>Advanced Mode</summary>
                <div className="training__grid">
                  {(
                    [
                      ['epochs', 'Epochs', 1, 300, 1],
                      ['batch_size', 'Batch size', 1, 512, 1],
                      ['image_size', 'ขนาดภาพ (px)', 64, 640, 32],
                      ['learning_rate', 'Learning rate', 0.000001, 1, 0.0001],
                    ] as const
                  ).map(([key, text, min, max, step]) => (
                    <label key={key} className="bt-field">
                      <span className="bt-label">{text}</span>
                      <input
                        className="bt-input"
                        type="number"
                        min={min}
                        max={max}
                        step={step}
                        value={config[key] ?? ''}
                        onChange={(e) => {
                          setConfig({ ...config, [key]: Number(e.target.value) });
                        }}
                      />
                    </label>
                  ))}
                  <label className="bt-field">
                    <span className="bt-label">อุปกรณ์</span>
                    <select
                      className="bt-select"
                      value={config.device ?? 'auto'}
                      onChange={(e) => {
                        setConfig({ ...config, device: e.target.value as TrainConfig['device'] });
                      }}
                    >
                      <option value="auto">อัตโนมัติ</option>
                      <option value="cuda">GPU</option>
                      <option value="cpu">CPU</option>
                    </select>
                  </label>
                </div>
              </details>
            ) : (
              <p className="bt-caption">
                Batch size, Learning rate และขนาดภาพ ตั้งให้อัตโนมัติตามเครื่อง (Advanced Mode มีใน Professional)
              </p>
            )}
            <button
              type="button"
              className="bt-btn bt-btn--primary bt-btn--lg"
              disabled={running || starting || project.read_only}
              onClick={() => void start()}
              data-testid="training-start"
            >
              {starting ? 'กำลังเตรียมข้อมูล…' : 'เริ่ม Train'}
            </button>
          </>
        )}
      </section>

      {job && (
        <section
          className="bt-card training__status"
          aria-labelledby="train-status"
          data-testid="training-status"
          aria-live="polite"
        >
          <h2 id="train-status" className="bt-h3">
            {running
              ? 'กำลัง Train'
              : job.status === 'completed'
                ? 'Train เสร็จแล้ว'
                : job.status === 'cancelled'
                  ? 'หยุดแล้ว'
                  : 'Train ไม่สำเร็จ'}
            {detail.run_id !== undefined && <span className="bt-caption"> · รอบที่ {detail.run_id}</span>}
          </h2>
          {detail.split && (
            <p className="bt-caption">
              แบ่งข้อมูล: Train {detail.split['train']} · Validation {detail.split['val']} · Test{' '}
              {detail.split['test']} รูป (แบ่งตาม Class ด้วย seed คงที่)
            </p>
          )}
          {hw && (
            <p className="bt-caption">
              อุปกรณ์: {hw.device === 'cuda' ? `GPU ${hw.gpu ?? ''}` : 'CPU'}
              {detail.batch_size ? ` · Batch ${String(detail.batch_size)}` : ''}
              {detail.oom ? ' · หน่วยความจำ GPU ไม่พอ ลด Batch อัตโนมัติแล้ว' : ''}
            </p>
          )}
          {running && (
            <>
              <div
                className="bt-progress"
                role="progressbar"
                aria-valuenow={Math.round(job.progress * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="bt-progress__bar" style={{ width: `${String(job.progress * 100)}%` }} />
              </div>
              <p>
                {detail.phase === 'starting'
                  ? 'กำลังโหลดโมเดลและข้อมูล…'
                  : detail.phase === 'evaluating'
                    ? 'กำลังวัดผลบนชุด Test…'
                    : `Epoch ${String(detail.epoch ?? '-')} / ${String(detail.total_epochs ?? config.epochs ?? '-')} · เหลือประมาณ ${formatDuration(detail.eta_seconds)}`}
              </p>
              <button
                type="button"
                className="bt-btn bt-btn--danger"
                onClick={() => void call('train.stop', {})}
                data-testid="training-stop"
              >
                หยุด Train (เก็บโมเดลที่ดีที่สุด)
              </button>
            </>
          )}
          {last && (
            <p data-testid="training-last-epoch">
              Epoch ล่าสุด: Validation accuracy <strong>{percent(last.val_accuracy)}</strong> · Validation loss{' '}
              {last.val_loss.toFixed(3)}
            </p>
          )}
          {detail.early_stop_epoch !== undefined && (
            <p className="bt-caption">หยุดเองที่ Epoch {detail.early_stop_epoch} เพราะผล Validation ไม่ดีขึ้นแล้ว</p>
          )}
          <EpochCharts epochs={epochs} />
          {job.status === 'failed' && job.error && (
            <div className="bt-alert bt-alert--danger" role="alert">
              {workErrorMessage(job.error)}
            </div>
          )}
          {job.status === 'completed' && (
            <a
              className="bt-btn bt-btn--primary"
              href={hrefFor('evaluation')}
              data-testid="training-see-results"
            >
              ดูผลการวัด (Evaluation)
            </a>
          )}
        </section>
      )}
    </div>
  );
}
