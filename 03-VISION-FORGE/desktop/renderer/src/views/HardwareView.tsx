/**
 * Hardware check (BT-04.02): what this computer has, whether it suits training, recommended settings,
 * a benchmark and a report to save. Everything is detected on this computer and nothing is sent anywhere.
 * Benchmark numbers come from random pictures, so time estimates are approximate and labelled as such.
 */
import { useCallback, useState } from 'react';
import type {
  BenchmarkResult,
  CudaState,
  HardwareInfo,
  HardwareWarning,
  TrainEstimate,
} from '../../../shared/ipc';
import { t, useT } from '../i18n';
import { call, formatDuration, useJob, useLoad, workErrorMessage } from '../work/work';

const GIB = 1024 ** 3;

export const gib = (b: number | null | undefined): string =>
  b === null || b === undefined || b <= 0 ? '—' : `${(b / GIB).toFixed(1)} GB`;

const ARCH_LABEL: Record<string, string> = {
  mobilenet_v3_large: 'MobileNetV3 Large',
  resnet18: 'ResNet-18',
};

export function cudaText(state: CudaState): string {
  switch (state) {
    case 'ok':
      return t('ใช้ GPU ได้ (CUDA พร้อม)', 'GPU ready (CUDA works)');
    case 'no_gpu':
      return t('ไม่พบ GPU NVIDIA: ใช้ CPU แทน', 'No NVIDIA GPU found: CPU is used instead');
    case 'gpu_too_old':
      return t(
        'GPU รุ่นเก่าเกินไปสำหรับ PyTorch (ต้อง Compute Capability 7.5 ขึ้นไป): ใช้ CPU แทน',
        'GPU is too old for PyTorch (needs compute capability 7.5 or newer): CPU is used instead',
      );
    case 'engine_missing':
      return t(
        'ยังไม่ได้ติดตั้ง AI Engine: ติดตั้งได้ที่หน้า Home',
        'The AI Engine is not installed yet: install it from Home',
      );
    case 'cpu_build':
      return t(
        'AI Engine ที่ติดตั้งเป็นรุ่น CPU: ติดตั้งใหม่ที่หน้า Home เพื่อใช้ GPU',
        'The installed AI Engine is the CPU build: reinstall it from Home to use the GPU',
      );
    case 'driver_too_old':
      return t(
        'Driver ของ GPU เก่ากว่าที่ PyTorch ต้องการ: อัปเดต Driver NVIDIA แล้วเปิดโปรแกรมใหม่',
        'The GPU driver is older than PyTorch needs: update the NVIDIA driver and restart',
      );
  }
}

export function warningText(w: HardwareWarning): string {
  switch (w.code) {
    case 'low_ram':
      return t(
        `RAM ${gib(w.have)} น้อยกว่าที่แนะนำ ${gib(w.need)}: ใช้ Batch เล็กและรูปขนาดเล็ก`,
        `RAM ${gib(w.have)} is below the recommended ${gib(w.need)}: use a small batch and small images`,
      );
    case 'low_vram':
      return t(
        `VRAM ${gib(w.have)} น้อยกว่าที่แนะนำ ${gib(w.need)}: อาจหน่วยความจำ GPU ไม่พอระหว่าง Train`,
        `VRAM ${gib(w.have)} is below the recommended ${gib(w.need)}: training may run out of GPU memory`,
      );
    case 'low_disk':
      return t(
        `พื้นที่ดิสก์เหลือ ${gib(w.have)} น้อยกว่า ${gib(w.need)}: Dataset และโมเดลอาจเก็บไม่พอ`,
        `Only ${gib(w.have)} of disk space is free (under ${gib(w.need)}): datasets and models may not fit`,
      );
    case 'ram_busy':
      return t(
        `RAM ว่างเหลือ ${gib(w.have)}: ปิดโปรแกรมอื่นก่อน Train`,
        `Only ${gib(w.have)} of RAM is free: close other programs before training`,
      );
    case 'gpu_unused':
      return t(
        'มี GPU แต่ยังใช้ไม่ได้ Training จะช้ากว่าปกติมาก',
        'A GPU is present but cannot be used, so training will be much slower',
      );
  }
}

/** BT-04.02.17: plain-text report the user can save and send to support. */
export function hardwareReport(info: HardwareInfo, est: TrainEstimate | null, now = new Date()): string {
  const g = info.gpus[0];
  const r = info.recommended;
  const lines = [
    'BIOTENSOR Vision Forge — Hardware Compatibility Report',
    `Created: ${now.toISOString()}`,
    '',
    `OS: ${info.os}`,
    `CPU: ${info.cpu.name || '—'} (${info.cpu.logical_cores} threads)`,
    `RAM: ${gib(info.ram.total_bytes)} total, ${gib(info.ram.available_bytes)} free`,
    `Disk (projects): ${gib(info.disk.free_bytes)} free of ${gib(info.disk.total_bytes)}`,
    g
      ? `GPU: ${g.name}, VRAM ${gib(g.vram_bytes)}, driver ${g.driver || '—'}, compute capability ${g.compute_capability ?? '—'}, driver CUDA ${g.driver_cuda ?? '—'}`
      : 'GPU: no NVIDIA GPU',
    ...info.video.map((v) => `Display adapter: ${v.name} (driver ${v.driver || '—'})`),
    `AI accelerator (NPU): ${info.accelerators.map((a) => a.name).join(', ') || 'none found'}`,
    `AI Engine: ${info.engine.available ? `PyTorch ${info.engine.torch ?? '—'}, device ${info.engine.device ?? '—'}` : 'not installed'}`,
    `CUDA compatibility: ${info.cuda.state}`,
    '',
    `Recommended device: ${r.device}${r.cpu_fallback ? ` (CPU fallback: ${r.fallback_reason ?? '—'})` : ''}`,
    `Recommended batch size: ${r.batch_size}`,
    `Recommended image size: ${r.image_size}`,
    `Recommended model: ${ARCH_LABEL[r.architecture] ?? r.architecture}`,
    ...r.warnings.map((w) => `Warning: ${w.code}`),
  ];
  const b = info.benchmark;
  if (b) {
    lines.push(
      '',
      `Benchmark (random pictures, approximate): ${ARCH_LABEL[b.architecture] ?? b.architecture} ${b.image_size}px on ${b.device}`,
      `  Training: ${b.train_images_per_second} images/s at batch ${b.batch_ok}`,
      `  Inference: ${Object.entries(b.inference_fps_by_size)
        .map(([s, f]) => `${s}px ${f} FPS`)
        .join(', ')}`,
    );
    if (b.peak_vram_bytes) lines.push(`  Peak GPU memory: ${gib(b.peak_vram_bytes)}`);
  }
  if (est?.train_seconds !== null && est?.train_seconds !== undefined)
    lines.push(
      `  Estimated training time: ~${Math.round(est.train_seconds / 60)} min for ${est.images} images × ${est.epochs} epochs`,
    );
  lines.push('', 'Detected on this computer only. Nothing in this report was sent anywhere.');
  return lines.join('\n') + '\n';
}

const loadInfo = () => call('hardware.info', {});

export function HardwareView() {
  const tr = useT();
  const [reload, setReload] = useState(0);
  const load = useCallback(() => call('hardware.info', reload ? { refresh: true } : {}), [reload]);
  const { value: info, error } = useLoad<HardwareInfo>(reload ? load : loadInfo);
  const [benchJob, setBenchJob] = useState<string | null>(null);
  const [bench, setBench] = useState<BenchmarkResult | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [images, setImages] = useState(1000);
  const [epochs, setEpochs] = useState(20);
  const [est, setEst] = useState<TrainEstimate | null>(null);
  const [saved, setSaved] = useState<boolean | null>(null);

  const job = useJob<BenchmarkResult>(benchJob, (j) => {
    if (j.status === 'completed' && j.result) {
      setBench(j.result);
      setReload((n) => n + 1);
    } else if (j.error) setBenchError(workErrorMessage(j.error));
    setBenchJob(null);
  });

  const runBench = async () => {
    setBenchError(null);
    const r = info?.recommended;
    const res = await call('hardware.benchmark', {
      ...(r ? { image_size: r.image_size, batch_size: r.batch_size, architecture: r.architecture } : {}),
    });
    if (res.ok) setBenchJob(res.value.job_id);
    else setBenchError(workErrorMessage(res.error));
  };

  const doEstimate = async () => {
    const res = await call('hardware.estimate', { images, epochs });
    if (res.ok) setEst(res.value.estimate);
  };

  const saveReport = async () => {
    if (!info) return;
    setSaved((await window.forge?.app.saveHardwareReport(hardwareReport(info, est))) ?? false);
  };

  if (error)
    return (
      <div className="bt-alert bt-alert--danger" role="alert">
        {workErrorMessage(error)}
      </div>
    );
  if (!info) return <p className="bt-caption">{tr('กำลังตรวจ Hardware…', 'Checking hardware…')}</p>;

  const g = info.gpus[0];
  const r = info.recommended;
  const shownBench = bench ?? info.benchmark;
  const running = job?.status === 'running' || benchJob !== null;
  const rows: [string, string, string][] = [
    ['cpu', 'CPU', `${info.cpu.name || '—'} · ${info.cpu.logical_cores} threads`],
    ['ram', 'RAM', `${gib(info.ram.total_bytes)} (${tr('ว่าง', 'free')} ${gib(info.ram.available_bytes)})`],
    ['gpu', 'GPU', g ? g.name : info.video.map((v) => v.name).join(', ') || tr('ไม่พบ', 'None found')],
    ['vram', 'VRAM', g ? `${gib(g.vram_bytes)} (${tr('ว่าง', 'free')} ${gib(g.vram_free_bytes)})` : '—'],
    ['cuda', 'CUDA', cudaText(info.cuda.state)],
    [
      'driver',
      'Driver',
      g ? `${g.driver}${g.driver_cuda ? ` · CUDA ${g.driver_cuda}` : ''}` : (info.video[0]?.driver ?? '—'),
    ],
    [
      'disk',
      tr('พื้นที่ดิสก์', 'Disk space'),
      `${tr('ว่าง', 'free')} ${gib(info.disk.free_bytes)} / ${gib(info.disk.total_bytes)}`,
    ],
    [
      'accel',
      'AI Accelerator (NPU)',
      info.accelerators.map((a) => a.name).join(', ') ||
        tr(
          'ไม่พบ (Vision Forge ใช้ GPU NVIDIA หรือ CPU)',
          'None found (Vision Forge uses an NVIDIA GPU or the CPU)',
        ),
    ],
  ];

  return (
    <div className="hardware" data-testid="hardware-view">
      <section className="bt-card" aria-labelledby="hw-facts">
        <div className="hardware__head">
          <h2 id="hw-facts" className="bt-h3">
            {tr('Hardware ของเครื่องนี้', 'This computer')}
          </h2>
          <button
            className="bt-btn bt-btn--ghost"
            type="button"
            onClick={() => {
              setReload((n) => n + 1);
            }}
          >
            {tr('ตรวจใหม่', 'Check again')}
          </button>
        </div>
        <dl className="hardware__facts">
          {rows.map(([id, label, value]) => (
            <div key={id} className="hardware__row" data-testid={`hw-${id}`}>
              <dt className="bt-label">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className="bt-caption">
          {tr(
            'ตรวจบนเครื่องนี้เท่านั้น ไม่มีข้อมูลถูกส่งออกจากเครื่อง',
            'Checked on this computer only. Nothing is sent anywhere.',
          )}
        </p>
      </section>

      <section className="bt-card" aria-labelledby="hw-rec" data-testid="hw-recommended">
        <h2 id="hw-rec" className="bt-h3">
          {tr('ค่าที่แนะนำสำหรับ Training', 'Recommended Training settings')}
        </h2>
        <dl className="hardware__facts">
          <div className="hardware__row">
            <dt className="bt-label">{tr('อุปกรณ์', 'Device')}</dt>
            <dd data-testid="hw-rec-device">
              {r.device === 'cuda' ? 'GPU (CUDA)' : tr('CPU (ใช้แทน GPU อัตโนมัติ)', 'CPU (automatic fallback)')}
            </dd>
          </div>
          <div className="hardware__row">
            <dt className="bt-label">Batch Size</dt>
            <dd data-testid="hw-rec-batch">{r.batch_size}</dd>
          </div>
          <div className="hardware__row">
            <dt className="bt-label">{tr('ขนาดรูป', 'Image size')}</dt>
            <dd data-testid="hw-rec-image">
              {r.image_size} × {r.image_size} px
            </dd>
          </div>
          <div className="hardware__row">
            <dt className="bt-label">{tr('โมเดล', 'Model')}</dt>
            <dd data-testid="hw-rec-model">{ARCH_LABEL[r.architecture] ?? r.architecture}</dd>
          </div>
        </dl>
        {r.warnings.length > 0 && (
          <ul className="hardware__warnings" data-testid="hw-warnings">
            {r.warnings.map((w) => (
              <li key={w.code} className="bt-alert bt-alert--warning">
                {warningText(w)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="bt-card" aria-labelledby="hw-bench" data-testid="hw-benchmark">
        <h2 id="hw-bench" className="bt-h3">
          Benchmark
        </h2>
        <p className="bt-caption">
          {tr(
            'วัดความเร็ว Train และ Inference ด้วยรูปสุ่ม ใช้เวลาประมาณ 30 วินาที ผลเป็นค่าประมาณ',
            'Measures training and inference speed with random pictures. Takes about 30 seconds; results are approximate.',
          )}
        </p>
        <button
          className="bt-btn bt-btn--primary"
          type="button"
          onClick={() => void runBench()}
          disabled={running || !info.engine.available}
          data-testid="hw-bench-run"
        >
          {running ? tr('กำลังวัด…', 'Measuring…') : tr('เริ่ม Benchmark', 'Run benchmark')}
        </button>
        {!info.engine.available && (
          <p className="bt-caption">
            {tr('ต้องติดตั้ง AI Engine ก่อน (หน้า Home)', 'Install the AI Engine first (Home)')}
          </p>
        )}
        {benchError && (
          <div className="bt-alert bt-alert--danger" role="alert" data-testid="hw-bench-error">
            {benchError}
          </div>
        )}
        {shownBench && (
          <dl className="hardware__facts" data-testid="hw-bench-result">
            <div className="hardware__row">
              <dt className="bt-label">{tr('ความเร็ว Train', 'Training speed')}</dt>
              <dd>
                {shownBench.train_images_per_second} {tr('รูป/วินาที', 'images/s')} (batch {shownBench.batch_ok},{' '}
                {shownBench.device.toUpperCase()})
              </dd>
            </div>
            <div className="hardware__row">
              <dt className="bt-label">Inference FPS</dt>
              <dd data-testid="hw-bench-fps">
                {Object.entries(shownBench.inference_fps_by_size)
                  .map(([s, f]) => `${s}px ${f}`)
                  .join(' · ')}
              </dd>
            </div>
            {shownBench.peak_vram_bytes ? (
              <div className="hardware__row">
                <dt className="bt-label">{tr('หน่วยความจำ GPU สูงสุด', 'Peak GPU memory')}</dt>
                <dd>{gib(shownBench.peak_vram_bytes)}</dd>
              </div>
            ) : null}
          </dl>
        )}
        {shownBench && (
          <div className="hardware__estimate">
            <label className="bt-field">
              <span className="bt-label">{tr('จำนวนรูป', 'Images')}</span>
              <input
                className="bt-input"
                type="number"
                min={0}
                max={10000000}
                value={images}
                onChange={(e) => {
                  setImages(Math.max(0, Math.floor(Number(e.target.value) || 0)));
                }}
                data-testid="hw-est-images"
              />
            </label>
            <label className="bt-field">
              <span className="bt-label">Epochs</span>
              <input
                className="bt-input"
                type="number"
                min={1}
                max={300}
                value={epochs}
                onChange={(e) => {
                  setEpochs(Math.min(300, Math.max(1, Math.floor(Number(e.target.value) || 1))));
                }}
              />
            </label>
            <button className="bt-btn bt-btn--secondary" type="button" onClick={() => void doEstimate()}>
              {tr('ประมาณเวลา', 'Estimate')}
            </button>
            {est && est.train_seconds !== null && (
              <p data-testid="hw-est-result">
                {tr('เวลา Train โดยประมาณ', 'Approximate training time')}: {formatDuration(est.train_seconds)}{' '}
                · Inference ~{est.inference_fps} FPS
              </p>
            )}
          </div>
        )}
      </section>

      <section className="bt-card" aria-labelledby="hw-report">
        <h2 id="hw-report" className="bt-h3">
          Hardware Compatibility Report
        </h2>
        <button
          className="bt-btn bt-btn--secondary"
          type="button"
          onClick={() => void saveReport()}
          data-testid="hw-save"
        >
          {tr('บันทึก Report (.txt)', 'Save report (.txt)')}
        </button>
        {saved === true && <p className="bt-caption">{tr('บันทึกแล้ว', 'Saved')}</p>}
        {saved === false && <p className="bt-caption">{tr('ไม่ได้บันทึก', 'Not saved')}</p>}
      </section>
    </div>
  );
}
