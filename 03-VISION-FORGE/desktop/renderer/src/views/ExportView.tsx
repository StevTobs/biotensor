/**
 * Export (BT-05.01.01 Export Native Model) and a quick test of an exported model on a picture.
 *
 * Export writes `exports/<name>/` in the Project (safetensors weights + native.json + export_report.json); the
 * engine reloads it and compares outputs before publishing it. Needs `forge.export.native` (has()).
 * ONNX / TensorRT / OpenVINO / TFLite are later Checklist steps.
 */
import { useState } from 'react';
import type { ExportInfo, ForgeError, OpenProjectInfo, Prediction } from '../../../shared/ipc';
import { can, type LicenseContextValue } from '../license/LicenseContext';
import { formatDateTime } from '../license/messages';
import { hrefFor } from '../routes';
import { call, percent, useJob, useLoad, workErrorMessage } from '../work/work';
import { useRuns } from './EvaluationView';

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
  const allowed = can(license?.status ?? null, 'forge.export.native');
  const { runs } = useRuns();
  const { value: listed, reload: reloadExports } = useLoad(exportList);
  const exports: ExportInfo[] = listed?.exports ?? [];
  const [error, setError] = useState<ForgeError | null>(null);
  const [exportJob, setExportJob] = useState<string | null>(null);
  const [predictJob, setPredictJob] = useState<{ id: string; name: string } | null>(null);

  const job = useJob<ExportResult>(exportJob, () => {
    reloadExports();
  });
  const pjob = useJob<{ predictions: Prediction[] }>(predictJob?.id ?? null);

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
    if (res.ok) setPredictJob({ id: res.value.job_id, name });
    else setError(res.error);
  };

  return (
    <div className="work export" data-testid="export-view">
      {!allowed && (
        <div className="bt-alert bt-alert--warning" role="status">
          สิทธิ์ใช้งานของคุณไม่รวมการ Export โมเดล
        </div>
      )}
      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="export-error">
          {workErrorMessage(error)}
        </div>
      )}

      <section className="bt-card" aria-labelledby="export-models">
        <h2 id="export-models" className="bt-h3">
          โมเดลที่ Train แล้ว
        </h2>
        {models.length === 0 ? (
          <p>
            ยังไม่มีโมเดล <a href={hrefFor('training')}>ไปหน้า Training</a>
          </p>
        ) : (
          <table className="bt-table" data-testid="export-models">
            <thead>
              <tr>
                <th scope="col">โมเดล</th>
                <th scope="col">สถาปัตยกรรม</th>
                <th scope="col">Accuracy (Test)</th>
                <th scope="col">
                  <span className="visually-hidden">คำสั่ง</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {models.map((r) => (
                <tr key={r.id}>
                  <th scope="row">{r.model?.name}</th>
                  <td>{r.architecture}</td>
                  <td className="bt-num">{percent(r.test_accuracy)}</td>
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
              ? 'กำลัง Export และตรวจผลหลัง Export…'
              : job.status === 'completed'
                ? `Export เสร็จ: ${job.result?.name ?? ''} (ตรวจผลก่อน / หลัง Export: ${job.result?.status === 'passed' ? 'ผ่าน' : 'ไม่ผ่าน'})`
                : job.error
                  ? workErrorMessage(job.error)
                  : 'Export ไม่สำเร็จ'}
          </p>
        )}
      </section>

      <section className="bt-card" aria-labelledby="export-files">
        <h2 id="export-files" className="bt-h3">
          ไฟล์ที่ Export แล้ว
        </h2>
        {exports.length === 0 ? (
          <p className="bt-caption">ยังไม่มี</p>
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
                    ทดสอบกับรูปภาพ
                  </button>
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost bt-btn--sm"
                    onClick={() => void window.forge?.work.reveal(e.name)}
                  >
                    เปิดโฟลเดอร์
                  </button>
                </div>
                {predictJob?.name === e.name && pjob && (
                  <div className="export__predict" aria-live="polite" data-testid="export-predict">
                    {pjob.status === 'running' ? (
                      'กำลังทดสอบ…'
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
        <p className="bt-caption">
          รูปแบบ Native (PyTorch safetensors + native.json) เตรียมไว้สำหรับ Vision Runtime (BT-05) · ONNX /
          TensorRT / OpenVINO / TFLite อยู่ในขั้นตอนถัดไป
        </p>
      </section>
    </div>
  );
}
