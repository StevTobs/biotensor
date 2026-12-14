/**
 * BT-04.04.12 Auto Label, .14 Model-assisted Labeling, .15 Confidence Threshold.
 *
 * A model exported from this project suggests labels / boxes / masks for pictures that have none yet.
 * Suggestions are saved as "model" annotations waiting for review: the person accepts or rejects them
 * (Annotation Review). Everything runs on this computer; no picture leaves it.
 */
import { useCallback, useState } from 'react';
import type { AutoLabelResult, ForgeError, LicenseStatus, OpenProjectInfo } from '../../../shared/ipc';
import { can } from '../license/LicenseContext';
import { useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, useJob, useLoad, workErrorMessage } from '../work/work';

const SHAPE_TASKS = new Set(['detection', 'instance-segmentation']);

function sameKind(projectTask: string, modelTask: string): boolean {
  if (projectTask === 'classification') return modelTask === 'classification';
  if (projectTask === 'detection') return modelTask === 'detection';
  return SHAPE_TASKS.has(modelTask);
}

export function AutoLabelPanel({
  project,
  license,
  onChanged,
}: {
  project: OpenProjectInfo;
  license: LicenseStatus | null;
  onChanged: () => void;
}) {
  const tr = useT();
  const allowed = can(license, 'forge.annotation.ai_assist');
  const loadExports = useCallback(() => call('export.list', {}), []);
  const loadPending = useCallback(() => call('annotation.pending', { limit: 1 }), []);
  const { value: exportsValue } = useLoad(loadExports);
  const { value: pendingValue, reload: reloadPending } = useLoad(loadPending);
  const models = (exportsValue?.exports ?? []).filter((e) => sameKind(project.task, e.task));
  const [model, setModel] = useState<string>('');
  const [threshold, setThreshold] = useState(0.5);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const chosen = model || models[0]?.name || '';

  const job = useJob<AutoLabelResult>(jobId, (j) => {
    setJobId(null);
    if (j.status === 'completed' && j.result) {
      const r = j.result;
      setNote(
        tr(
          `เสนอ Label ให้ ${String(r.labelled)} รูป (${String(r.suggestions)} รายการ) รอตรวจใน Annotation Review` +
            (r.unreadable ? ` · อ่านรูปไม่ได้ ${String(r.unreadable)} รูป` : '') +
            (r.unknown_classes.length ? ` · ไม่พบ Class: ${r.unknown_classes.join(', ')}` : ''),
          `Suggested labels for ${String(r.labelled)} pictures (${String(r.suggestions)} items), waiting in Annotation Review` +
            (r.unreadable ? ` · ${String(r.unreadable)} unreadable` : '') +
            (r.unknown_classes.length ? ` · unknown classes: ${r.unknown_classes.join(', ')}` : ''),
        ),
      );
      onChanged();
      reloadPending();
    } else if (j.status === 'failed' && j.error) setError(j.error);
    else if (j.status === 'cancelled') setNote(tr('ยกเลิกแล้ว ไม่มีการบันทึก', 'Cancelled; nothing was saved'));
  });
  const running = jobId !== null;

  const start = async () => {
    setError(null);
    setNote(null);
    const res = await call('annotation.autoLabel', { name: chosen, threshold, scope: 'unlabeled' });
    if (!res.ok) setError(res.error);
    else setJobId(res.value.job_id);
  };

  const review = async (value: 'accepted' | 'rejected') => {
    setError(null);
    const list = await call('annotation.pending', { limit: 1000 });
    if (!list.ok) {
      setError(list.error);
      return;
    }
    const ids = list.value.items.map((i) => i.id);
    if (ids.length === 0) return;
    const res = await call('annotation.review', { annotation_ids: ids, review: value });
    if (!res.ok) setError(res.error);
    else {
      setNote(
        value === 'accepted'
          ? tr(`ยอมรับ ${String(ids.length)} รายการ`, `Accepted ${String(ids.length)} items`)
          : tr(
              `ปฏิเสธ ${String(ids.length)} รายการ (ไม่ใช้ Train)`,
              `Rejected ${String(ids.length)} items (not trained)`,
            ),
      );
      onChanged();
      reloadPending();
    }
  };

  const clear = async () => {
    setError(null);
    const res = await call('annotation.clearSuggestions', {});
    if (!res.ok) setError(res.error);
    else {
      setNote(
        tr(
          `ลบคำแนะนำที่ยังไม่ตรวจ ${String(res.value.removed)} รายการ`,
          `Removed ${String(res.value.removed)} unreviewed suggestions`,
        ),
      );
      onChanged();
      reloadPending();
    }
  };

  const pending = pendingValue?.total ?? 0;

  return (
    <details className="bt-card autolabel" data-testid="autolabel">
      <summary className="bt-h3">
        {tr('AI ช่วย Label (Auto Label)', 'AI-assisted labelling (Auto Label)')}
      </summary>
      {!allowed ? (
        <p className="bt-caption" data-testid="autolabel-locked">
          {tr(
            'Auto Label และ Model-assisted Labeling มีใน Vision Forge Professional',
            'Auto Label and model-assisted labelling are in Vision Forge Professional',
          )}
        </p>
      ) : models.length === 0 ? (
        <p className="bt-caption" data-testid="autolabel-no-model">
          {tr(
            'ยังไม่มีโมเดลของ Project นี้: Train แล้ว Export สักรอบก่อน จากนั้นให้โมเดลช่วยติด Label รูปที่เหลือ',
            'No model for this project yet: train and export one first, then let it label the remaining pictures',
          )}{' '}
          <a href={hrefFor('training')}>{tr('ไปหน้า Training', 'Go to Training')}</a>
        </p>
      ) : (
        <div className="autolabel__body">
          <p className="bt-caption">
            {tr(
              'โมเดลจะเสนอ Label ให้รูปที่ยังไม่มี Annotation บันทึกเป็น "คำแนะนำของโมเดล" รอคุณตรวจก่อน งานที่ทำมือไว้จะไม่ถูกแทนที่ ประมวลผลในเครื่องนี้เท่านั้น',
              'The model suggests labels for pictures without annotations. They are saved as model suggestions waiting for your review; manual work is never replaced. Runs on this computer only.',
            )}
          </p>
          <label className="bt-field">
            <span className="bt-label">{tr('โมเดล', 'Model')}</span>
            <select
              className="bt-select"
              value={chosen}
              onChange={(e) => {
                setModel(e.target.value);
              }}
              data-testid="autolabel-model"
            >
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name} · {m.architecture}
                </option>
              ))}
            </select>
          </label>
          <label className="bt-field">
            <span className="bt-label">
              {tr('Confidence Threshold', 'Confidence threshold')}: {threshold.toFixed(2)}
            </span>
            <input
              type="range"
              min={0.05}
              max={0.99}
              step={0.01}
              value={threshold}
              onChange={(e) => {
                setThreshold(Number(e.target.value));
              }}
              data-testid="autolabel-threshold"
            />
            <span className="bt-caption">
              {tr(
                'ค่าสูง = เสนอเฉพาะที่โมเดลมั่นใจมาก (น้อยแต่แม่น) · ค่าต่ำ = เสนอมากขึ้นแต่ต้องตรวจมากขึ้น',
                'Higher = only confident suggestions (fewer, more precise) · lower = more suggestions to review',
              )}
            </span>
          </label>
          <div className="annotate__nav">
            <button
              type="button"
              className="bt-btn bt-btn--primary"
              disabled={running || project.read_only || !chosen}
              onClick={() => void start()}
              data-testid="autolabel-start"
            >
              {running
                ? tr(
                    `กำลังเสนอ Label… ${String(Math.round((job?.progress ?? 0) * 100))}%`,
                    `Labelling… ${String(Math.round((job?.progress ?? 0) * 100))}%`,
                  )
                : tr('ให้โมเดลช่วย Label รูปที่ยังไม่มี Label', 'Label the unlabelled pictures')}
            </button>
            {running && (
              <button
                type="button"
                className="bt-btn bt-btn--ghost"
                onClick={() => void (jobId && call('job.cancel', { id: jobId }))}
                data-testid="autolabel-cancel"
              >
                {tr('ยกเลิก', 'Cancel')}
              </button>
            )}
          </div>
        </div>
      )}
      {pending > 0 && (
        <div className="annotate__nav" data-testid="autolabel-pending">
          <span className="bt-caption">
            {tr(
              `คำแนะนำรอตรวจ ${String(pending)} รายการ`,
              `${String(pending)} suggestions waiting for review`,
            )}
          </span>
          <button
            type="button"
            className="bt-btn bt-btn--sm bt-btn--secondary"
            disabled={project.read_only}
            onClick={() => void review('accepted')}
            data-testid="autolabel-accept-all"
          >
            {tr('ยอมรับทั้งหมด', 'Accept all')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--sm bt-btn--ghost"
            disabled={project.read_only}
            onClick={() => void review('rejected')}
            data-testid="autolabel-reject-all"
          >
            {tr('ปฏิเสธทั้งหมด', 'Reject all')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--sm bt-btn--ghost"
            disabled={project.read_only}
            onClick={() => void clear()}
            data-testid="autolabel-clear"
          >
            {tr('ลบคำแนะนำที่ยังไม่ตรวจ', 'Remove unreviewed suggestions')}
          </button>
        </div>
      )}
      {note && (
        <p className="bt-caption" role="status" data-testid="autolabel-note">
          {note}
        </p>
      )}
      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="autolabel-error">
          {workErrorMessage(error)}
        </div>
      )}
    </details>
  );
}
