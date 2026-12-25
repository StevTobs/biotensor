/**
 * Export (BT-05.01.01 Export Native Model) and a quick test of an exported model on a picture.
 *
 * Export writes `exports/<name>/` in the Project (safetensors weights + native.json + export_report.json); the
 * engine reloads it and compares outputs before publishing it. Needs `forge.export.native` (has()).
 * B-03: "Vision Runtime package" makes a .btpkg (ONNX FP32, unsigned) next to the export; needs `forge.export.onnx`
 * (checked again by the engine host). TensorRT / OpenVINO / TFLite are later Checklist steps.
 */
import { useMemo, useState } from 'react';
import type {
  Detection,
  ExportInfo,
  ForgeError,
  OpenProjectInfo,
  PicturePreview,
  Prediction,
} from '../../../shared/ipc';
import { can, type LicenseContextValue } from '../license/LicenseContext';
import { formatDateTime } from '../license/messages';
import { useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, percent, useJob, useLoad, workErrorMessage } from '../work/work';
import { useRuns } from './EvaluationView';
import { CameraTest, SpeedTest, VideoTest } from './ModelTests';
import { maskCss, maskImageUrl } from './maskOverlay';

interface ExportResult {
  name: string;
  status: string;
}

const exportList = () => call('export.list', {});

export function ExportView({
  project,
  license,
}: {
  project: OpenProjectInfo;
  license: LicenseContextValue | null;
}) {
  const tr = useT();
  const allowed = can(license?.status ?? null, 'forge.export.native');
  const { runs } = useRuns();
  const { value: listed, reload: reloadExports } = useLoad(exportList);
  const exports: ExportInfo[] = listed?.exports ?? [];
  const [error, setError] = useState<ForgeError | null>(null);
  const [exportJob, setExportJob] = useState<string | null>(null);
  const [predictJob, setPredictJob] = useState<{
    id: string;
    name: string;
    preview: PicturePreview | null;
  } | null>(null);

  const job = useJob<ExportResult>(exportJob, () => {
    reloadExports();
  });
  const pjob = useJob<{ predictions: Prediction[]; detections?: Detection[] }>(predictJob?.id ?? null);

  const models = (runs ?? []).filter((r) => r.model);

  const runExport = async (modelId: number) => {
    setError(null);
    const res = await call('export.run', { model_id: modelId });
    if (res.ok) setExportJob(res.value.job_id);
    else setError(res.error);
  };

  const test = async (name: string) => {
    setError(null);
    const res = await window.forge?.work.predict(name);
    if (!res) return;
    if (res.ok) setPredictJob({ id: res.value.job_id, name, preview: res.value.preview ?? null });
    else setError(res.error);
  };

  return (
    <div className="work export" data-testid="export-view">
      {!allowed && (
        <div className="bt-alert bt-alert--warning" role="status">
          {tr('สิทธิ์ใช้งานของคุณไม่รวมการ Export โมเดล', 'Your License does not include model Export')}
        </div>
      )}
      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="export-error">
          {workErrorMessage(error)}
        </div>
      )}

      <section className="bt-card" aria-labelledby="export-models">
        <h2 id="export-models" className="bt-h3">
          {tr('โมเดลที่ Train แล้ว', 'Trained models')}
        </h2>
        {models.length === 0 ? (
          <p>
            {tr('ยังไม่มีโมเดล', 'No models yet.')}{' '}
            <a href={hrefFor('training')}>{tr('ไปหน้า Training', 'Go to Training')}</a>
          </p>
        ) : (
          <table className="bt-table" data-testid="export-models">
            <thead>
              <tr>
                <th scope="col">{tr('โมเดล', 'Model')}</th>
                <th scope="col">{tr('สถาปัตยกรรม', 'Architecture')}</th>
                <th scope="col">{tr('ผล Test', 'Test result')}</th>
                <th scope="col">
                  <span className="visually-hidden">{tr('คำสั่ง', 'Actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {models.map((r) => (
                <tr key={r.id}>
                  <th scope="row">{r.model?.name}</th>
                  <td>{r.architecture}</td>
                  <td className="bt-num">
                    {r.test_map50 !== null && r.test_map50 !== undefined
                      ? `mAP@0.5 ${percent(r.test_map50)}`
                      : `Accuracy ${percent(r.test_accuracy)}`}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="bt-btn bt-btn--primary bt-btn--sm"
                      disabled={!allowed || project.read_only || job?.status === 'running'}
                      onClick={() => r.model && void runExport(r.model.id)}
                      data-testid="export-run"
                    >
                      Export (Native)
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {job && (
          <p aria-live="polite" data-testid="export-status">
            {job.status === 'running'
              ? tr('กำลัง Export และตรวจผลหลัง Export…', 'Exporting and checking the exported model…')
              : job.status === 'completed'
                ? tr(
                    `Export เสร็จ: ${job.result?.name ?? ''} (ตรวจผลก่อน / หลัง Export: ${job.result?.status === 'passed' ? 'ผ่าน' : 'ไม่ผ่าน'})`,
                    `Export finished: ${job.result?.name ?? ''} (before / after Export check: ${job.result?.status === 'passed' ? 'passed' : 'failed'})`,
                  )
                : job.error
                  ? workErrorMessage(job.error)
                  : tr('Export ไม่สำเร็จ', 'Export failed')}
          </p>
        )}
      </section>

      <section className="bt-card" aria-labelledby="export-files">
        <h2 id="export-files" className="bt-h3">
          {tr('ไฟล์ที่ Export แล้ว', 'Exported files')}
        </h2>
        {exports.length === 0 ? (
          <p className="bt-caption">{tr('ยังไม่มี', 'None yet')}</p>
        ) : (
          <ul className="export__list" data-testid="export-list">
            {exports.map((e) => (
              <li key={e.name} className="export__item">
                <div>
                  <strong className="bt-mono">{e.name}</strong>
                  <div className="bt-caption">
                    {e.architecture} · {e.classes.length} Class ({e.classes.slice(0, 6).join(', ')}
                    {e.classes.length > 6 ? ', …' : ''}) · {formatDateTime(e.created_at)}
                  </div>
                </div>
                <div className="export__actions">
                  <button
                    type="button"
                    className="bt-btn bt-btn--secondary bt-btn--sm"
                    onClick={() => void test(e.name)}
                  >
                    {tr('ทดสอบกับรูปภาพ', 'Test with an image')}
                  </button>
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost bt-btn--sm"
                    onClick={() => void window.forge?.work.reveal(e.name)}
                  >
                    {tr('เปิดโฟลเดอร์', 'Open folder')}
                  </button>
                </div>
                <VideoTest name={e.name} />
                <SpeedTest info={e} onDone={reloadExports} />
                {can(license?.status ?? null, 'forge.export.onnx') && <RuntimePackage name={e.name} />}
                {predictJob?.name === e.name && pjob && (
                  <div className="export__predict" aria-live="polite" data-testid="export-predict">
                    {predictJob.preview && (
                      <PredictPreview
                        preview={predictJob.preview}
                        top={pjob.status === 'completed' ? pjob.result?.predictions[0] : undefined}
                        detections={pjob.status === 'completed' ? pjob.result?.detections : undefined}
                      />
                    )}
                    {pjob.status === 'running' ? (
                      tr('กำลังทดสอบ…', 'Testing…')
                    ) : pjob.status === 'completed' && pjob.result?.detections ? (
                      pjob.result.detections.length === 0 ? (
                        tr('ไม่พบวัตถุที่ Confidence ≥ 50%', 'No objects found at confidence ≥ 50%')
                      ) : (
                        <ol data-testid="export-detections">
                          {pjob.result.detections.slice(0, 10).map((d, i) => (
                            <li key={i}>
                              {d.name} <span className="bt-num">{percent(d.score)}</span>{' '}
                              <span className="bt-caption">
                                [{d.box.map((v) => Math.round(v)).join(', ')}] px
                              </span>
                            </li>
                          ))}
                        </ol>
                      )
                    ) : pjob.status === 'completed' && pjob.result ? (
                      <ol>
                        {pjob.result.predictions.slice(0, 3).map((p) => (
                          <li key={p.class_id}>
                            {p.name} <span className="bt-num">{percent(p.score)}</span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      pjob.error && workErrorMessage(pjob.error)
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {exports.length > 0 && (
          <>
            <h3 className="bt-h4">{tr('ทดสอบกับกล้องสด', 'Live camera test')}</h3>
            <CameraTest exports={exports} allowed={can(license?.status ?? null, 'forge.eval.live_camera')} />
          </>
        )}
        <p className="bt-caption">
          {tr(
            'รูปแบบ Native (PyTorch safetensors + native.json) เตรียมไว้สำหรับ Vision Runtime (BT-05) · ONNX / TensorRT / OpenVINO / TFLite อยู่ในขั้นตอนถัดไป',
            'The Native format (PyTorch safetensors + native.json) is prepared for Vision Runtime (BT-05) · ONNX / TensorRT / OpenVINO / TFLite come in later steps',
          )}
        </p>
      </section>
    </div>
  );
}

/** Box and label colour of the i-th object, matching its mask (B-07). */
const colorOf = maskCss;

/** The tested picture with the result on it: the top Class (classification), the boxes (detection) or the
 *  masks and boxes (instance segmentation). */
function PredictPreview({
  preview,
  top,
  detections,
}: {
  preview: PicturePreview;
  top?: Prediction | undefined;
  detections?: Detection[] | undefined;
}) {
  const tr = useT();
  const { width: w, height: h } = preview;
  const stroke = Math.max(2, Math.round(Math.max(w, h) / 300));
  const font = Math.max(12, Math.round(Math.max(w, h) / 32));
  const shown = useMemo(() => (detections ?? []).slice(0, 10), [detections]);
  // B-07: the model's own masks (Instance Segmentation), in the same picture-pixel space as the boxes
  const maskUrl = useMemo(
    () =>
      maskImageUrl(
        shown.map((d) => d.mask),
        w,
        h,
      ),
    [shown, w, h],
  );
  return (
    <figure className="export__preview" data-testid="export-preview">
      <div
        className="export__preview-frame"
        style={{ width: `min(100%, ${Math.round((280 * w) / h)}px, 480px)` }}
      >
        <img src={preview.url} alt={tr('รูปที่ใช้ทดสอบ', 'Tested picture')} />
        {shown.length > 0 && (
          <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
            {maskUrl && (
              <image
                href={maskUrl}
                x={0}
                y={0}
                width={w}
                height={h}
                preserveAspectRatio="none"
                data-testid="export-preview-masks"
              />
            )}
            {shown.map((d, i) => (
              <g key={i}>
                <rect
                  x={d.box[0]}
                  y={d.box[1]}
                  width={d.box[2]}
                  height={d.box[3]}
                  fill="none"
                  stroke={maskUrl && d.mask ? colorOf(i) : 'var(--bt-color-accent, #22d3ee)'}
                  strokeWidth={stroke}
                />
                <text
                  x={d.box[0] + stroke}
                  y={Math.max(font, d.box[1] - stroke)}
                  fontSize={font}
                  fill={maskUrl && d.mask ? colorOf(i) : 'var(--bt-color-accent, #22d3ee)'}
                  paintOrder="stroke"
                  stroke="#000"
                  strokeWidth={stroke}
                >
                  {d.name} {percent(d.score)}
                </text>
              </g>
            ))}
          </svg>
        )}
        {top && !detections && (
          <span className="export__preview-label" data-testid="export-preview-label">
            {top.name} <span className="bt-num">{percent(top.score)}</span>
          </span>
        )}
      </div>
    </figure>
  );
}

interface PackageResult {
  package: string;
  bytes: number;
  consistency: { passed: number; checks: number; pictures: number } | null;
}

/** B-03: a package for Vision Runtime (ONNX FP32), checked against this model before it is saved. */
function RuntimePackage({ name }: { name: string }) {
  const tr = useT();
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const job = useJob<PackageResult>(jobId);
  const start = async () => {
    setError(null);
    const res = await call('export.package', { name });
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };
  const step = typeof job?.detail['step'] === 'string' ? job.detail['step'] : '';
  const why = error ?? (job?.status === 'failed' ? job.error : null);
  return (
    <div className="export__package" data-testid="export-package">
      <button
        type="button"
        className="bt-btn bt-btn--secondary bt-btn--sm"
        data-testid="export-package-start"
        disabled={job?.status === 'running'}
        onClick={() => void start()}
      >
        {tr('สร้างแพ็กเกจ Vision Runtime (ONNX FP32)', 'Create Vision Runtime package (ONNX FP32)')}
      </button>
      <span className="bt-caption" aria-live="polite" data-testid="export-package-status">
        {job?.status === 'running' &&
          (step === 'convert'
            ? tr(
                'กำลังแปลงเป็น ONNX และตรวจผลเทียบกับโมเดลเดิม…',
                'Converting to ONNX and checking it against the original…',
              )
            : step === 'verify'
              ? tr(
                  'กำลังตรวจแพ็กเกจแบบเดียวกับ Vision Runtime…',
                  'Checking the package the way Vision Runtime does…',
                )
              : tr('กำลังสร้างแพ็กเกจ…', 'Creating the package…'))}
        {job?.status === 'completed' &&
          job.result &&
          tr(
            `สร้างแล้ว: ${job.result.package} (${(job.result.bytes / 1024 ** 2).toFixed(1)} MB) เปิดได้ใน Vision Runtime · อยู่ในโฟลเดอร์ของไฟล์ Export นี้ · ไม่ได้ลงลายเซ็น`,
            `Created: ${job.result.package} (${(job.result.bytes / 1024 ** 2).toFixed(1)} MB), opens in Vision Runtime · in this export's folder · not signed`,
          )}
        {job?.status === 'cancelled' && tr('ยกเลิกแล้ว ไม่มีแพ็กเกจถูกบันทึก', 'Cancelled. No package was saved.')}
      </span>
      {why && (
        <p className="bt-alert bt-alert--danger" role="alert" data-testid="export-package-error">
          {workErrorMessage(why)}
        </p>
      )}
    </div>
  );
}
