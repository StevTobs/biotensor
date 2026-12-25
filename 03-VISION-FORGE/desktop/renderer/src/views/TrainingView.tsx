/**
 * Training (BT-04.05) for Image Classification, Object Detection and Instance Segmentation.
 *
 * Beginner Mode: pick a model and a length; batch size, learning rate and image size are chosen automatically
 * from the machine (GPU / CPU). Advanced Mode (only with `forge.training.advanced_mode`) shows those settings.
 * Progress, loss, accuracy / mAP, precision / recall / F1 per epoch and resource use are live; Stop keeps the
 * best model so far. Stopped or interrupted runs resume from their last epoch; more runs can wait in a queue.
 * The test split is never used during training: results appear on the Evaluation page.
 */
import { useCallback, useState } from 'react';
import type {
  AugmentKey,
  EpochMetrics,
  ForgeError,
  OpenProjectInfo,
  ResourceUse,
  TrainConfig,
} from '../../../shared/ipc';
import { can, type LicenseContextValue } from '../license/LicenseContext';
import { readOnlyMessage } from '../project/project';
import { hrefFor } from '../routes';
import { t, useT } from '../i18n';
import { call, formatDuration, percent, useJob, useLoad, workErrorMessage } from '../work/work';
import { WeightsRecovery } from './WeightsRecovery';

const lengths = () =>
  [
    { epochs: 10, label: t('เร็ว', 'Fast'), note: t('10 รอบ', '10 epochs') },
    { epochs: 20, label: t('มาตรฐาน', 'Standard'), note: t('20 รอบ (แนะนำ)', '20 epochs (recommended)') },
    { epochs: 40, label: t('ละเอียด', 'Thorough'), note: t('40 รอบ', '40 epochs') },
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
  resumed_from_epoch?: number | null;
  resources?: ResourceUse;
  vram_used_bytes?: number | null;
}

const AUGMENTS = (): [AugmentKey, string, boolean][] => [
  ['flip', t('กลับซ้าย-ขวา', 'Horizontal flip'), true],
  ['vflip', t('กลับบน-ล่าง', 'Vertical flip'), false],
  ['rotate', t('หมุนเล็กน้อย', 'Small rotation'), false],
  ['scale', t('ย่อ / ขยาย / ครอป', 'Scale / crop'), true],
  ['color', t('ปรับแสงและสี', 'Brightness and colour'), true],
];

const gib = (b?: number) => (b === undefined ? '-' : `${(b / 1024 ** 3).toFixed(1)} GB`);

export function ResourceLine({
  use,
  vram,
}: {
  use?: ResourceUse | undefined;
  vram?: number | null | undefined;
}) {
  const tr = useT();
  if (!use && !vram) return null;
  const parts: string[] = [];
  if (use?.cpu_percent !== undefined) parts.push(`CPU ${String(Math.round(use.cpu_percent))}%`);
  if (use?.ram_used_bytes !== undefined)
    parts.push(`RAM ${gib(use.ram_used_bytes)} / ${gib(use.ram_total_bytes)}`);
  if (use?.gpu_percent !== undefined) parts.push(`GPU ${String(Math.round(use.gpu_percent))}%`);
  if (use?.vram_used_bytes !== undefined)
    parts.push(`VRAM ${gib(use.vram_used_bytes)} / ${gib(use.vram_total_bytes)}`);
  else if (vram) parts.push(`VRAM (PyTorch) ${gib(vram)}`);
  return (
    <p className="bt-caption" data-testid="training-resources">
      {tr('การใช้ทรัพยากร:', 'Resource use:')} {parts.join(' · ')}
    </p>
  );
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

const values = (epochs: EpochMetrics[], key: keyof EpochMetrics): number[] =>
  epochs.map((e) => e[key]).filter((v): v is number => typeof v === 'number');

export function EpochCharts({ epochs }: { epochs: EpochMetrics[] }) {
  if (epochs.length === 0) return null;
  const detection = epochs.some((e) => e.val_map50 !== undefined);
  return (
    <div className="training__charts" data-testid="training-charts">
      {detection ? (
        <LineChart
          label="mAP (Validation)"
          max={1}
          series={[
            { name: 'mAP@0.5', color: '#39E6B0', values: values(epochs, 'val_map50') },
            { name: 'mAP@0.5:0.95', color: '#4C8DFF', values: values(epochs, 'val_map') },
          ]}
        />
      ) : (
        <LineChart
          label="Accuracy"
          max={1}
          series={[
            { name: 'Train', color: '#4C8DFF', values: values(epochs, 'train_accuracy') },
            { name: 'Validation', color: '#39E6B0', values: values(epochs, 'val_accuracy') },
          ]}
        />
      )}
      <LineChart
        label="Loss"
        series={[
          { name: 'Train', color: '#4C8DFF', values: values(epochs, 'train_loss') },
          { name: 'Validation', color: '#FFB547', values: values(epochs, 'val_loss') },
        ]}
      />
      {epochs.some((e) => e.val_f1 !== undefined) && (
        <LineChart
          label="Precision / Recall / F1 (Validation)"
          max={1}
          series={[
            { name: 'Precision', color: '#4C8DFF', values: values(epochs, 'val_precision') },
            { name: 'Recall', color: '#FFB547', values: values(epochs, 'val_recall') },
            { name: 'F1', color: '#39E6B0', values: values(epochs, 'val_f1') },
          ]}
        />
      )}
    </div>
  );
}

/** One line about the latest epoch, for classification or detection. */
export function lastEpochText(last: EpochMetrics): string {
  if (last.val_map50 !== undefined)
    return `Validation mAP@0.5 ${percent(last.val_map50)} · mAP@0.5:0.95 ${percent(last.val_map ?? 0)} · F1 ${percent(last.val_f1 ?? 0)}`;
  return `Validation accuracy ${percent(last.val_accuracy ?? 0)} · Validation loss ${(last.val_loss ?? 0).toFixed(3)}${
    last.val_f1 !== undefined ? ` · F1 ${percent(last.val_f1)}` : ''
  }`;
}

const trainOptions = () => call('train.options', {});
const trainRuns = () => call('train.runs', {});
const datasetVersions = () => call('dataset.versions', {});

export function TrainingView({
  project,
  license,
}: {
  project: OpenProjectInfo;
  license: LicenseContextValue | null;
}) {
  const advancedAllowed = can(license?.status ?? null, 'forge.training.advanced_mode');
  const { value: options, error: optionsError, reload: reloadOptions } = useLoad(trainOptions);
  const { value: runsNow, reload: reloadRuns } = useLoad(trainRuns);
  const loadQueue = useCallback(() => call('train.queue', {}), []);
  const { value: queueNow, reload: reloadQueue } = useLoad(loadQueue);
  const { value: versionList } = useLoad(datasetVersions);
  const versions = versionList?.versions ?? [];
  const [versionId, setVersionId] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Partial<TrainConfig>>({});
  const [advanced, setAdvanced] = useState(false);
  const [startedJob, setStartedJob] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [starting, setStarting] = useState(false);
  const [weightsRepaired, setWeightsRepaired] = useState(false);
  const tr = useT();
  const shapes = project.task !== 'classification';
  const architectures = (options?.architectures ?? []).filter((a) => a.task === project.task);
  const defaultArch =
    options?.default_by_task?.[project.task] ?? architectures[0]?.name ?? options?.default_architecture;
  const taskDefaults: Partial<TrainConfig> = shapes ? { image_size: 512, batch_size: 4, epochs: 40 } : {};
  const config: Partial<TrainConfig> = {
    ...(options?.defaults ?? {}),
    ...taskDefaults,
    ...(defaultArch ? { architecture: defaultArch } : {}),
    device: 'auto',
    ...overrides,
  };
  const setConfig = (next: Partial<TrainConfig>) => {
    setOverrides(next);
  };

  // A run started before the page opened (or before a UI reload) is followed too.
  const jobId = startedJob ?? runsNow?.running_job ?? null;
  const job = useJob(jobId);
  const detail = (job?.detail ?? {}) as TrainDetail;
  const running = job?.status === 'running';

  const start = async (queue = false) => {
    setStarting(true);
    setWeightsRepaired(false);
    setError(null);
    setNote(null);
    const params: Partial<TrainConfig> & { queue?: boolean; version_id?: number } = {};
    if (config.architecture) params.architecture = config.architecture;
    if (config.epochs) params.epochs = config.epochs;
    if (advanced && advancedAllowed) {
      const { batch_size, learning_rate, image_size, device, optimizer, augment } = config;
      Object.assign(params, { batch_size, learning_rate, image_size, device });
      if (optimizer) params.optimizer = optimizer;
      if (augment) params.augment = augment;
    }
    if (versionId !== null && versions.some((v) => v.id === versionId)) params.version_id = versionId;
    if (queue) params.queue = true;
    const res = await call('train.start', params);
    setStarting(false);
    if (!res.ok) setError(res.error);
    else if ('queued' in res.value) {
      setNote(
        t(
          `เพิ่มเข้าคิวแล้ว (ลำดับที่ ${String(res.value.position)}) จะเริ่มเองเมื่อรอบปัจจุบันเสร็จ`,
          `Added to the queue (position ${String(res.value.position)}); it starts when the current run ends`,
        ),
      );
      reloadQueue();
    } else setStartedJob(res.value.job_id);
  };

  const resume = async (runId: number) => {
    setError(null);
    const res = await call('train.resume', { run_id: runId });
    if (res.ok) setStartedJob(res.value.job_id);
    else setError(res.error);
    reloadRuns();
  };

  const unqueue = async (id: number) => {
    await call('train.unqueue', { id });
    reloadQueue();
  };

  // B-14: a model of this task without its pretrained weights, or the engine refused a missing / damaged file
  const weightsCodes = [error?.code, job?.status === 'failed' ? job.error?.code : undefined];
  const weightsDamaged = weightsCodes.includes('BT-ENG-3005');
  const weightsTrouble =
    weightsDamaged ||
    weightsCodes.includes('BT-ENG-3004') ||
    (error?.code === 'BT-ENG-2201' && error.reason === 'pretrained_missing') ||
    (options?.available === true && architectures.some((a) => options.pretrained?.[a.name] === false));

  const resumable = (runsNow?.runs ?? []).filter((r) => r.resumable);
  const queued = queueNow?.queue ?? [];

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
      {(weightsTrouble || weightsRepaired) && (
        <WeightsRecovery
          verify={weightsDamaged}
          onRepaired={() => {
            setError(null);
            setWeightsRepaired(true); // keeps the confirmation on screen after the warning clears
            reloadOptions();
          }}
        />
      )}

      <section className="bt-card training__setup" aria-labelledby="train-setup">
        <h2 id="train-setup" className="bt-h3">
          {tr('ตั้งค่าการ Train', 'Training settings')}
        </h2>
        {!options ? (
          <p className="bt-caption">
            {tr(
              'กำลังตรวจ AI Engine และฮาร์ดแวร์… (ครั้งแรกอาจใช้เวลาหลายวินาที)',
              'Checking AI Engine and hardware… (the first check can take several seconds)',
            )}
          </p>
        ) : !options.available ? (
          <div className="bt-alert bt-alert--warning" data-testid="training-unavailable">
            {tr('AI Engine ยังไม่พร้อมบนเครื่องนี้', 'AI Engine is not ready on this computer')} (
            {options.reason === 'not_installed'
              ? tr('ยังไม่ได้ติดตั้ง', 'not installed')
              : options.reason === 'engine_failed'
                ? tr(
                    'อัปเดตให้ตรงกับแอปเวอร์ชันนี้ไม่สำเร็จ ลองใหม่ที่หน้า Home ส่วน "สถานะระบบ"',
                    'could not be updated to this app version; try again from Home, under "System status"',
                  )
                : options.reason?.startsWith('engine_')
                  ? tr(
                      'กำลังอัปเดตให้ตรงกับแอปเวอร์ชันนี้ รอสักครู่แล้วเปิดหน้านี้ใหม่',
                      'being updated to this app version; wait a moment and open this page again',
                    )
                  : tr('ตรวจไม่ผ่าน', 'check failed')}
            )
            {options.reason === 'not_installed' &&
              tr(' · ติดตั้งได้ที่หน้า Home ส่วน "สถานะระบบ"', ' · Install it from Home, under "System status"')}
          </div>
        ) : (
          <>
            <p data-testid="training-device">
              {tr('อุปกรณ์:', 'Device:')}{' '}
              <strong>
                {options.device === 'cuda'
                  ? `GPU ${options.gpu ?? ''}`
                  : tr('CPU (ไม่พบ GPU ที่ใช้ได้ จะช้ากว่า)', 'CPU (no usable GPU found, slower)')}
              </strong>
              {options.torch && <span className="bt-caption"> · PyTorch {options.torch}</span>}
            </p>
            <div className="bt-field">
              <span className="bt-label">{tr('โมเดล', 'Model')}</span>
              <div className="training__choices" role="radiogroup" aria-label={tr('โมเดล', 'Model')}>
                {architectures.map((a) => (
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
                      <span className="bt-badge bt-badge--warning">
                        {tr('ไม่มีน้ำหนักตั้งต้น', 'No pretrained weights')}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            </div>
            <div className="bt-field">
              <span className="bt-label">{tr('ความยาวการ Train', 'Training length')}</span>
              <div
                className="training__choices"
                role="radiogroup"
                aria-label={tr('ความยาวการ Train', 'Training length')}
              >
                {lengths().map((l) => (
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
                    <span className="bt-caption">
                      {l.note} · {tr('หยุดเองเมื่อไม่ดีขึ้น', 'stops early when no longer improving')}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            {versions.length > 0 && (
              <label className="bt-field">
                <span className="bt-label">{tr('ข้อมูลที่ใช้ Train', 'Data to train on')}</span>
                <select
                  className="bt-select"
                  value={versionId ?? ''}
                  onChange={(e) => {
                    setVersionId(e.target.value === '' ? null : Number(e.target.value));
                  }}
                  data-testid="training-version"
                >
                  <option value="">{tr('Annotation ปัจจุบัน', 'Current annotations')}</option>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {tr('เวอร์ชัน', 'Version')} {v.name} ({v.images} {tr('รูป', 'images')})
                    </option>
                  ))}
                </select>
                <span className="bt-caption">
                  {tr(
                    'เวอร์ชันใช้รูป Annotation และการแบ่งชุดตามที่บันทึกไว้ ผลจึงเทียบกันได้แม้แก้ Annotation ภายหลัง',
                    'A version uses its saved images, annotations and split, so results stay comparable after later edits',
                  )}
                </span>
              </label>
            )}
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
                      ['image_size', tr('ขนาดภาพ (px)', 'Image size (px)'), 64, 1024, 32],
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
                    <span className="bt-label">{tr('อุปกรณ์', 'Device')}</span>
                    <select
                      className="bt-select"
                      value={config.device ?? 'auto'}
                      onChange={(e) => {
                        setConfig({ ...config, device: e.target.value as TrainConfig['device'] });
                      }}
                    >
                      <option value="auto">{tr('อัตโนมัติ', 'Automatic')}</option>
                      <option value="cuda">GPU</option>
                      <option value="cpu">CPU</option>
                    </select>
                  </label>
                  <label className="bt-field">
                    <span className="bt-label">Optimizer</span>
                    <select
                      className="bt-select"
                      value={config.optimizer ?? 'adamw'}
                      data-testid="training-optimizer"
                      onChange={(e) => {
                        setConfig({ ...config, optimizer: e.target.value as 'adamw' | 'sgd' });
                      }}
                    >
                      <option value="adamw">AdamW</option>
                      <option value="sgd">SGD (momentum)</option>
                    </select>
                  </label>
                </div>
                <fieldset className="training__augment" data-testid="training-augment">
                  <legend className="bt-label">{tr('Data Augmentation', 'Data Augmentation')}</legend>
                  {AUGMENTS().map(([key, text, on]) => (
                    <label key={key} className="bt-check">
                      <input
                        type="checkbox"
                        checked={config.augment?.[key] ?? on}
                        onChange={(e) => {
                          setConfig({ ...config, augment: { ...config.augment, [key]: e.target.checked } });
                        }}
                      />
                      {text}
                    </label>
                  ))}
                </fieldset>
              </details>
            ) : (
              <p className="bt-caption">
                {tr(
                  'Batch size, Learning rate และขนาดภาพ ตั้งให้อัตโนมัติตามเครื่อง (Advanced Mode มีใน Professional)',
                  'Batch size, Learning rate and image size are set automatically for this computer (Advanced Mode is in Professional)',
                )}
              </p>
            )}
            <div className="annotate__nav">
              <button
                type="button"
                className="bt-btn bt-btn--primary bt-btn--lg"
                disabled={running || starting || project.read_only}
                onClick={() => void start()}
                data-testid="training-start"
              >
                {starting ? tr('กำลังเตรียมข้อมูล…', 'Preparing data…') : tr('เริ่ม Train', 'Start Training')}
              </button>
              {running && (
                <button
                  type="button"
                  className="bt-btn bt-btn--secondary bt-btn--lg"
                  disabled={starting || project.read_only}
                  onClick={() => void start(true)}
                  data-testid="training-queue"
                >
                  {tr('เพิ่มเข้าคิว (Train ต่อจากรอบนี้)', 'Add to queue (run after this one)')}
                </button>
              )}
            </div>
            {note && (
              <p className="bt-caption" role="status" data-testid="training-note">
                {note}
              </p>
            )}
          </>
        )}
      </section>

      {queued.length > 0 && (
        <section className="bt-card" aria-labelledby="train-queue" data-testid="training-queue-list">
          <h2 id="train-queue" className="bt-h3">
            {tr('คิวการ Train', 'Training queue')}
          </h2>
          <ul>
            {queued.map((q) => (
              <li key={q.id}>
                {tr('ลำดับที่', 'Position')} {q.position} · {q.architecture ?? '-'} ·{' '}
                {q.epochs ? `${String(q.epochs)} epochs` : ''}{' '}
                <button
                  type="button"
                  className="bt-btn bt-btn--sm bt-btn--ghost"
                  onClick={() => void unqueue(q.id)}
                >
                  {tr('เอาออกจากคิว', 'Remove')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!running && resumable.length > 0 && (
        <section className="bt-card" aria-labelledby="train-resume" data-testid="training-resumable">
          <h2 id="train-resume" className="bt-h3">
            {tr('Train ต่อจากที่ค้างไว้', 'Resume a stopped run')}
          </h2>
          <ul>
            {resumable.map((r) => (
              <li key={r.id}>
                {tr('รอบที่', 'Run')} {r.id} · {r.architecture} ·{' '}
                {r.status === 'interrupted'
                  ? tr('โปรแกรมปิดระหว่าง Train', 'The app closed during training')
                  : r.status === 'cancelled'
                    ? tr('หยุดโดยผู้ใช้', 'Stopped by you')
                    : tr('ไม่สำเร็จ', 'Failed')}{' '}
                <button
                  type="button"
                  className="bt-btn bt-btn--sm bt-btn--secondary"
                  disabled={project.read_only}
                  onClick={() => void resume(r.id)}
                  data-testid={`training-resume-${String(r.id)}`}
                >
                  {tr('Train ต่อ', 'Resume')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {job && (
        <section
          className="bt-card training__status"
          aria-labelledby="train-status"
          data-testid="training-status"
          aria-live="polite"
        >
          <h2 id="train-status" className="bt-h3">
            {running
              ? tr('กำลัง Train', 'Training')
              : job.status === 'completed'
                ? tr('Train เสร็จแล้ว', 'Training complete')
                : job.status === 'cancelled'
                  ? tr('หยุดแล้ว', 'Stopped')
                  : tr('Train ไม่สำเร็จ', 'Training failed')}
            {detail.run_id !== undefined && (
              <span className="bt-caption">
                {' '}
                · {tr('รอบที่', 'Run')} {detail.run_id}
              </span>
            )}
          </h2>
          {detail.split && (
            <p className="bt-caption">
              {tr('แบ่งข้อมูล:', 'Data split:')} Train {detail.split['train']} · Validation {detail.split['val']}{' '}
              · Test {detail.split['test']}{' '}
              {tr('รูป (แบ่งตาม Class ด้วย seed คงที่)', 'images (stratified by Class with a fixed seed)')}
              {detail.resumed_from_epoch
                ? tr(
                    ` · Train ต่อจาก Epoch ${String(detail.resumed_from_epoch)}`,
                    ` · resumed after Epoch ${String(detail.resumed_from_epoch)}`,
                  )
                : ''}
            </p>
          )}
          {hw && (
            <p className="bt-caption">
              {tr('อุปกรณ์:', 'Device:')} {hw.device === 'cuda' ? `GPU ${hw.gpu ?? ''}` : 'CPU'}
              {detail.batch_size ? ` · Batch ${String(detail.batch_size)}` : ''}
              {detail.oom
                ? tr(
                    ' · หน่วยความจำ (GPU หรือ RAM) ไม่พอ ลด Batch อัตโนมัติแล้ว',
                    ' · Not enough memory (GPU or RAM), Batch size reduced automatically',
                  )
                : ''}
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
              <p className="training__status">
                {/* turns while the engine works, also in steps that have no percentage (loading, evaluating) */}
                <span
                  className="bt-spinner"
                  role="status"
                  aria-label={tr('กำลังทำงาน', 'Working')}
                  data-testid="training-spinner"
                />
                {detail.phase === 'starting'
                  ? tr('กำลังโหลดโมเดลและข้อมูล…', 'Loading model and data…')
                  : detail.phase === 'evaluating'
                    ? tr('กำลังวัดผลบนชุด Test…', 'Evaluating on the Test set…')
                    : `Epoch ${String(detail.epoch ?? '-')} / ${String(detail.total_epochs ?? config.epochs ?? '-')} · ${tr(
                        `เหลือประมาณ ${formatDuration(detail.eta_seconds)}`,
                        `about ${formatDuration(detail.eta_seconds)} left`,
                      )}`}
              </p>
              <ResourceLine use={detail.resources} vram={detail.vram_used_bytes} />
              <button
                type="button"
                className="bt-btn bt-btn--danger"
                onClick={() => void call('train.stop', {})}
                data-testid="training-stop"
              >
                {tr(
                  'หยุด Train (เก็บโมเดลที่ดีที่สุด และ Train ต่อภายหลังได้)',
                  'Stop Training (keep the best model; you can resume later)',
                )}
              </button>
            </>
          )}
          {last && (
            <p data-testid="training-last-epoch">
              {tr('Epoch ล่าสุด:', 'Latest Epoch:')} <strong>{lastEpochText(last)}</strong>
            </p>
          )}
          {detail.early_stop_epoch !== undefined && (
            <p className="bt-caption">
              {tr(
                `หยุดเองที่ Epoch ${String(detail.early_stop_epoch)} เพราะผล Validation ไม่ดีขึ้นแล้ว`,
                `Stopped early at Epoch ${String(detail.early_stop_epoch)} because Validation results stopped improving`,
              )}
            </p>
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
              {tr('ดูผลการวัด (Evaluation)', 'View results (Evaluation)')}
            </a>
          )}
        </section>
      )}
    </div>
  );
}
