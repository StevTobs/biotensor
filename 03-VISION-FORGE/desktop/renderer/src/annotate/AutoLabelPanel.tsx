/**
 * BT-04.04.12 Auto Label, .14 Model-assisted Labeling, .15 Confidence Threshold.
 *
 * A model exported from this project suggests labels / boxes / masks for pictures that have none yet.
 * Suggestions are saved as "model" annotations waiting for review: the person accepts or rejects them
 * (Annotation Review). Everything runs on this computer; no picture leaves it.
 *
 * Detection projects can also use a ready-made COCO detector (80 everyday objects) with no training at all:
 * it labels Classes whose names match a COCO object (car, person, dog ...). Its weights download once.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AutoLabelResult,
  ForgeError,
  JobInfo,
  LicenseStatus,
  OpenProjectInfo,
} from '../../../shared/ipc';
import { can } from '../license/LicenseContext';
import { useT } from '../i18n';
import { hrefFor } from '../routes';
import { call, useJob, useLoad, workErrorMessage } from '../work/work';
import { onShapeSaves, saveUnsavedShapes } from './ShapeEditor';

const SHAPE_TASKS = new Set(['detection', 'instance-segmentation']);

/** Learn-and-label cycle: a short training run is enough to suggest labels; the full run is on Training. */
const QUICK = { classification: { epochs: 8, patience: 3 }, shapes: { epochs: 15, patience: 5 } };
type Step = 'train' | 'export' | 'label';

/** Follows a job until it ends. */
async function finished(
  id: string,
  onProgress: (p: number) => void,
  stopped: () => boolean,
): Promise<JobInfo> {
  for (;;) {
    const res = await call('job.get', { id });
    if (!res.ok) return { id, status: 'failed', error: res.error } as unknown as JobInfo;
    const j = res.value;
    if (j.status !== 'running') return j;
    onProgress(j.progress);
    if (stopped()) await call('job.cancel', { id });
    await new Promise((r) => setTimeout(r, 800));
  }
}

function sameKind(projectTask: string, modelTask: string): boolean {
  if (projectTask === 'classification') return modelTask === 'classification';
  if (projectTask === 'detection') return modelTask === 'detection';
  return SHAPE_TASKS.has(modelTask);
}

export function AutoLabelPanel({
  project,
  license,
  onChanged,
  onWriting,
}: {
  project: OpenProjectInfo;
  license: LicenseStatus | null;
  onChanged: () => void;
  /** True while the host is rewriting this Project's annotations (the editor must not save over it). */
  onWriting?: (writing: boolean) => void;
}) {
  const tr = useT();
  const allowed = can(license, 'forge.annotation.ai_assist');
  const loadExports = useCallback(() => call('export.list', {}), []);
  const loadPending = useCallback(() => call('annotation.pending', { limit: 1 }), []);
  const { value: exportsValue, reload: reloadExports } = useLoad(loadExports);
  const { value: pendingValue, reload: reloadPending } = useLoad(loadPending);
  const isDetection = project.task === 'detection';
  const loadCoco = useCallback(
    () =>
      isDetection ? call('annotation.cocoInfo', {}) : Promise.resolve({ ok: true as const, value: null }),
    [isDetection],
  );
  const { value: coco, reload: reloadCoco } = useLoad(loadCoco);
  const [source, setSource] = useState<'model' | 'coco' | 'cycle'>('model');
  const models = (exportsValue?.exports ?? []).filter((e) => sameKind(project.task, e.task));
  const [model, setModel] = useState<string>('');
  const [threshold, setThreshold] = useState(0.5);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [unsavedEdits, setUnsavedEdits] = useState(false);
  const chosen = model || models[0]?.name || '';

  /**
   * BUG-02: a picture's next save replaces all its shapes, so boxes / masks drawn but not saved yet would wipe
   * suggestions the job adds, or undo an accept / reject / clear. Save them first; do nothing while any stays
   * unsaved (the editor keeps them and shows why).
   */
  const saveEditsFirst = async (): Promise<boolean> => {
    if (!SHAPE_TASKS.has(project.task)) return true;
    const saved = await saveUnsavedShapes(project.id);
    setUnsavedEdits(!saved);
    return saved;
  };
  // The warning goes away by itself once the editor manages to save everything.
  useEffect(() => {
    if (!SHAPE_TASKS.has(project.task)) return undefined;
    return onShapeSaves(project.id, (allSaved) => {
      if (allSaved) setUnsavedEdits(false);
    });
  }, [project.id, project.task]);
  /** Saving first, asking the host, accept / reject / clear: one action at a time, even on a double click. */
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const guarded = async (work: () => Promise<void>, lock = true): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    if (lock) setBusy(true);
    try {
      await work();
    } finally {
      busyRef.current = false;
      if (lock) setBusy(false);
    }
  };

  /** Why nothing was suggested, and what to do next. */
  const noneFound = (from: 'model' | 'coco' | 'cycle'): string =>
    from === 'coco'
      ? tr(
          'AI สำเร็จรูปไม่พบวัตถุของ Class ที่ตรงกันในรูปที่เหลือ ลองลด Confidence Threshold',
          'The ready-made AI found no objects of the matched Classes in the remaining pictures. Try a lower confidence threshold.',
        )
      : tr(
          'โมเดลยังไม่พบอะไรเลย (ยังเรียนจากตัวอย่างไม่พอ) ติดป้ายเพิ่ม' +
            (isDetection
              ? ' แนะนำอย่างน้อย 20–50 รูปต่อ Class สำหรับ Detection'
              : ' แนะนำอย่างน้อย 10–20 รูปต่อ Class') +
            ' หรือลด Confidence Threshold แล้วลองใหม่' +
            (coco?.matches.length ? ' หรือใช้ "AI สำเร็จรูป (COCO)" ด้านบนซึ่งไม่ต้อง Train' : ''),
          'The model found nothing yet (too few examples). Label more' +
            (isDetection
              ? ' (at least 20–50 pictures per Class for Detection)'
              : ' (at least 10–20 pictures per Class)') +
            ' or lower the confidence threshold and try again' +
            (coco?.matches.length ? ', or use the ready-made AI (COCO) above, which needs no training' : '') +
            '.',
        );
  const job = useJob<AutoLabelResult>(jobId, (j) => {
    setJobId(null);
    if (j.status === 'completed' && j.result) {
      const r = j.result;
      if (r.suggestions === 0 && r.unreadable < r.images) {
        setNote(noneFound(source));
        if (source === 'coco') reloadCoco();
        return;
      }
      if (source === 'coco') reloadCoco();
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
    } else {
      if (j.status === 'failed' && j.error) setError(j.error);
      else if (j.status === 'cancelled') setNote(tr('ยกเลิกแล้ว ไม่มีการบันทึก', 'Cancelled; nothing was saved'));
      // the editor unlocks now: show it what the host really has
      onChanged();
    }
  });
  const [cycle, setCycle] = useState<{ step: Step; progress: number; job: string | null } | null>(null);
  const stopCycle = useRef(false);
  const running = jobId !== null || cycle !== null || busy;
  // Training and exporting do not touch annotations; editing stays possible until the labelling step.
  const writing = busy || jobId !== null || cycle?.step === 'label';
  useEffect(() => {
    onWriting?.(writing);
  }, [writing, onWriting]);
  useEffect(() => () => onWriting?.(false), [onWriting]);

  /** One click: quick-train on the checked labels, export, then suggest labels for the rest. */
  const learnAndLabel = () =>
    guarded(async () => {
      try {
        await runCycle();
      } finally {
        setCycle(null); // also when a request threw: the editor must not stay locked
      }
    }, false);
  const runCycle = async () => {
    setError(null);
    setNote(null);
    stopCycle.current = false;
    const fail = (e: ForgeError | null | undefined) => {
      setCycle(null);
      if (e) setError(e);
    };
    const follow = async (step: Step, id: string) => {
      setCycle({ step, progress: 0, job: id });
      return finished(
        id,
        (p) => {
          setCycle({ step, progress: p, job: id });
        },
        () => stopCycle.current,
      );
    };
    setCycle({ step: 'train', progress: 0, job: null });
    const train = await call(
      'train.start',
      SHAPE_TASKS.has(project.task) ? QUICK.shapes : QUICK.classification,
    );
    if (!train.ok) {
      fail(train.error);
      return;
    }
    if (!('job_id' in train.value)) {
      fail(null);
      return;
    }
    const trained = await follow('train', train.value.job_id);
    if (trained.status !== 'completed') {
      if (trained.status === 'cancelled') setNote(tr('ยกเลิกแล้ว', 'Cancelled'));
      fail(trained.error);
      return;
    }
    const runs = await call('train.runs', {});
    const runId = train.value.run_id;
    const modelId = runs.ok ? runs.value.runs.find((r) => r.id === runId)?.model?.id : undefined;
    if (modelId === undefined) {
      fail(runs.ok ? null : runs.error);
      return;
    }
    const exp = await call('export.run', { model_id: modelId });
    if (!exp.ok) {
      fail(exp.error);
      return;
    }
    const exported = await follow('export', exp.value.job_id);
    if (exported.status !== 'completed') {
      fail(exported.error);
      return;
    }
    reloadExports();
    setModel(exp.value.name);
    setSource('cycle');
    setCycle({ step: 'label', progress: 0, job: null });
    if (!(await saveEditsFirst())) {
      fail(null);
      return;
    }
    const label = await call('annotation.autoLabel', { name: exp.value.name, threshold, scope: 'unlabeled' });
    setCycle(null);
    if (!label.ok) {
      fail(label.error);
      return;
    }
    setJobId(label.value.job_id);
  };
  const stepLabel = (step: Step): string =>
    step === 'train'
      ? tr('1/3 เรียนจากรูปที่ติดป้ายแล้ว', '1/3 Learning from labelled pictures')
      : step === 'export'
        ? tr('2/3 เตรียมโมเดล', '2/3 Preparing the model')
        : tr('3/3 เสนอป้ายให้รูปที่เหลือ', '3/3 Suggesting labels for the rest');

  const start = () =>
    guarded(async () => {
      setError(null);
      setNote(null);
      setSource('model');
      if (!(await saveEditsFirst())) return;
      const res = await call('annotation.autoLabel', { name: chosen, threshold, scope: 'unlabeled' });
      if (!res.ok) setError(res.error);
      else setJobId(res.value.job_id);
    });

  const startCoco = () =>
    guarded(async () => {
      setError(null);
      setNote(null);
      setSource('coco');
      if (!(await saveEditsFirst())) return;
      const res = await call('annotation.autoLabel', { source: 'coco', threshold, scope: 'unlabeled' });
      if (!res.ok) setError(res.error);
      else setJobId(res.value.job_id);
    });
  const percent = String(Math.round((job?.progress ?? 0) * 100));
  const downloading = job?.detail['phase'] === 'downloading';

  const review = (value: 'accepted' | 'rejected') => guarded(() => reviewAll(value));
  const reviewAll = async (value: 'accepted' | 'rejected') => {
    setError(null);
    if (!(await saveEditsFirst())) return;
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

  const clear = () => guarded(clearAll);
  const clearAll = async () => {
    setError(null);
    if (!(await saveEditsFirst())) return;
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
      ) : (
        <div className="autolabel__body">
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
          {isDetection && coco?.available && (
            <div className="autolabel__coco" data-testid="autolabel-coco">
              <h4 className="bt-h4">
                {tr('AI สำเร็จรูป (COCO) ไม่ต้อง Train', 'Ready-made AI (COCO), no training')}
              </h4>
              {coco.matches.length > 0 ? (
                <>
                  <p className="bt-caption" data-testid="autolabel-coco-matches">
                    {tr('ตีกรอบให้ Class: ', 'Draws boxes for Classes: ')}
                    {coco.matches
                      .map((m) =>
                        m.coco.length === 1 && m.coco[0] === m.class.toLowerCase()
                          ? m.class
                          : `${m.class} (${m.coco.join(', ')})`,
                      )
                      .join(' · ')}
                  </p>
                  <div className="annotate__nav">
                    <button
                      type="button"
                      className="bt-btn bt-btn--primary"
                      disabled={running || project.read_only}
                      onClick={() => void startCoco()}
                      data-testid="autolabel-coco-start"
                    >
                      {jobId && source === 'coco'
                        ? downloading
                          ? tr(
                              `กำลังดาวน์โหลดโมเดล COCO… ${percent}%`,
                              `Downloading the COCO model… ${percent}%`,
                            )
                          : tr(`กำลังตีกรอบ… ${percent}%`, `Labelling… ${percent}%`)
                        : tr('ให้ AI สำเร็จรูปตีกรอบรูปที่ยังไม่มีกรอบ', 'Box the unlabelled pictures')}
                    </button>
                    {jobId && source === 'coco' && (
                      <button
                        type="button"
                        className="bt-btn bt-btn--ghost"
                        onClick={() => void call('job.cancel', { id: jobId })}
                        data-testid="autolabel-coco-cancel"
                      >
                        {tr('ยกเลิก', 'Cancel')}
                      </button>
                    )}
                  </div>
                  {!coco.downloaded && (
                    <p className="bt-caption" data-testid="autolabel-coco-download">
                      {tr(
                        `ครั้งแรกจะดาวน์โหลดโมเดลประมาณ ${String(Math.round(coco.bytes / 1e6))} MB (ดาวน์โหลดโมเดลเท่านั้น รูปของคุณไม่ถูกส่งออกจากเครื่อง)`,
                        `The first time downloads a model of about ${String(Math.round(coco.bytes / 1e6))} MB (the model only; your pictures never leave this computer)`,
                      )}
                    </p>
                  )}
                </>
              ) : (
                <p className="bt-caption" data-testid="autolabel-coco-nomatch">
                  {tr(
                    'รู้จักวัตถุทั่วไป 80 ชนิด เช่น person, car, truck, bus, motorcycle, bicycle, dog, cat, bottle, chair ตั้งชื่อ Class เป็นชื่อวัตถุ (อังกฤษ หรือไทย เช่น รถยนต์ คน) เพื่อใช้ได้ทันที วัตถุเฉพาะทาง เช่น ตำหนิบนชิ้นงาน ให้ใช้ "เรียนรู้และเสนอป้าย" ด้านล่าง',
                    'Knows 80 everyday objects, e.g. person, car, truck, bus, motorcycle, bicycle, dog, cat, bottle, chair. Name a Class after the object to use it right away. For special objects such as defects, use "Learn and suggest" below.',
                  )}
                </p>
              )}
              <p className="bt-caption autolabel__credit" data-testid="autolabel-coco-credit">
                {tr(
                  'โมเดล Faster R-CNN MobileNetV3 จาก torchvision (BSD-3-Clause) ฝึกด้วยชุดข้อมูล COCO © COCO Consortium (CC BY 4.0)',
                  'Faster R-CNN MobileNetV3 model from torchvision (BSD-3-Clause), trained on the COCO dataset © COCO Consortium (CC BY 4.0)',
                )}
              </p>
            </div>
          )}
          <div className="autolabel__cycle" data-testid="autolabel-cycle">
            <p className="bt-caption">
              {tr(
                'วิธีที่แนะนำ: ติดป้ายเองสักส่วน (อย่างน้อย 3 รูปต่อ Class) แล้วกด "เรียนรู้และเสนอป้าย" โปรแกรมจะ Train โมเดลแบบเร็วจากงานที่คุณตรวจแล้ว และเสนอป้ายให้รูปที่เหลือ ตรวจ / แก้ แล้วกดซ้ำ ยิ่งทำหลายรอบยิ่งแม่น (คำแนะนำที่ยังไม่ตรวจจะไม่ถูกนำไป Train)',
                'Recommended: label a part yourself (at least 3 pictures per Class), then press "Learn and suggest". A quick model is trained on the work you checked and suggests labels for the rest. Review / fix them and press again: every round gets more accurate (unchecked suggestions are never trained on).',
              )}
            </p>
            <div className="annotate__nav">
              <button
                type="button"
                className="bt-btn bt-btn--primary"
                disabled={running || project.read_only}
                onClick={() => void learnAndLabel()}
                data-testid="autolabel-learn"
              >
                {cycle
                  ? `${stepLabel(cycle.step)}… ${String(Math.round(cycle.progress * 100))}%`
                  : tr('เรียนรู้และเสนอป้าย', 'Learn and suggest')}
              </button>
              {cycle && (
                <button
                  type="button"
                  className="bt-btn bt-btn--ghost"
                  onClick={() => {
                    stopCycle.current = true;
                  }}
                  data-testid="autolabel-learn-cancel"
                >
                  {tr('ยกเลิก', 'Cancel')}
                </button>
              )}
            </div>
          </div>
          {models.length === 0 ? (
            <p className="bt-caption" data-testid="autolabel-no-model">
              {tr(
                'หรือ Train แบบเต็มที่หน้า Training แล้ว Export เพื่อใช้โมเดลนั้นเสนอป้าย',
                'Or train a full model on the Training page and export it to suggest labels with it',
              )}{' '}
              <a href={hrefFor('training')}>{tr('ไปหน้า Training', 'Go to Training')}</a>
            </p>
          ) : (
            <>
              <h4 className="bt-h4">{tr('ใช้โมเดลที่มีอยู่', 'Use an existing model')}</h4>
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
              <div className="annotate__nav">
                <button
                  type="button"
                  className="bt-btn bt-btn--primary"
                  disabled={running || project.read_only || !chosen}
                  onClick={() => void start()}
                  data-testid="autolabel-start"
                >
                  {jobId && source === 'model'
                    ? tr(`กำลังเสนอ Label… ${percent}%`, `Labelling… ${percent}%`)
                    : tr('ให้โมเดลช่วย Label รูปที่ยังไม่มี Label', 'Label the unlabelled pictures')}
                </button>
                {jobId && source === 'model' && (
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost"
                    onClick={() => void call('job.cancel', { id: jobId })}
                    data-testid="autolabel-cancel"
                  >
                    {tr('ยกเลิก', 'Cancel')}
                  </button>
                )}
              </div>
            </>
          )}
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
            disabled={running || project.read_only}
            onClick={() => void review('accepted')}
            data-testid="autolabel-accept-all"
          >
            {tr('ยอมรับทั้งหมด', 'Accept all')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--sm bt-btn--ghost"
            disabled={running || project.read_only}
            onClick={() => void review('rejected')}
            data-testid="autolabel-reject-all"
          >
            {tr('ปฏิเสธทั้งหมด', 'Reject all')}
          </button>
          <button
            type="button"
            className="bt-btn bt-btn--sm bt-btn--ghost"
            disabled={running || project.read_only}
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
      {unsavedEdits && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="autolabel-unsaved">
          {tr(
            'ยังมีการแก้ไขที่บันทึกไม่สำเร็จ จึงยังไม่เริ่ม (ไม่อย่างนั้นการบันทึกครั้งถัดไปจะทับผลของ AI) แก้ให้บันทึกได้ก่อน แล้วลองอีกครั้ง',
            'Some edits are not saved yet, so this did not start (their next save would overwrite the AI results). Get them saved first, then try again.',
          )}
        </div>
      )}
      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="autolabel-error">
          {workErrorMessage(error)}
        </div>
      )}
    </details>
  );
}
