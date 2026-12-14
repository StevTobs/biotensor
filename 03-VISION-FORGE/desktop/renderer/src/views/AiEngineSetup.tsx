import { useCallback, useEffect, useState } from 'react';
import type { AiStatus, ForgeError } from '../../../shared/ipc';
import { call, percent, useJob, useLoad, workErrorMessage } from '../work/work';

/**
 * BT-06.03.03 AI Runtime Installation / BT-06.03.04 GPU Compatibility Check, on the Home page.
 * The installer is small; PyTorch and the AI engine are installed here on demand from the official PyTorch
 * servers (CUDA build when an NVIDIA driver is found). Nothing from the user's projects is uploaded.
 */
const STEP_LABEL: Record<string, string> = {
  venv: 'เตรียมพื้นที่',
  torch: 'ดาวน์โหลด PyTorch',
  engine: 'ติดตั้ง BIOTENSOR AI Engine',
  verify: 'ตรวจสอบการติดตั้ง',
  weights: 'ดาวน์โหลดน้ำหนักโมเดลตั้งต้น',
  switch: 'กำลังเปิดใช้งาน',
};

const aiStatus = () => call('ai.status', {});

export function AiEngineSetup({ onInstalled }: { onInstalled?: () => void }) {
  const { value: st, reload } = useLoad(aiStatus);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const installing = st?.installing ?? false;

  // A running install (started before a page change) is picked up again.
  useEffect(() => {
    if (!installing || jobId) return;
    let stale = false;
    void call('job.list', { active: true }).then((res) => {
      if (stale || !res.ok) return;
      const running = res.value.jobs.find((j) => j.kind === 'ai_install');
      if (running) setJobId(running.id);
    });
    return () => {
      stale = true;
    };
  }, [installing, jobId]);

  const job = useJob(
    jobId,
    useCallback(
      (j: { status: string; error: ForgeError | null }) => {
        setJobId(null);
        if (j.status === 'failed' && j.error) setError(j.error);
        reload();
        if (j.status === 'completed') onInstalled?.();
      },
      [reload, onInstalled],
    ),
  );

  const start = async () => {
    setError(null);
    const res = await call('ai.install', {});
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };

  if (!st) return <span className="bt-caption">กำลังตรวจ…</span>;
  return <AiEngineState st={st} job={job} error={error} onStart={start} />;
}

function AiEngineState({
  st,
  job,
  error,
  onStart,
}: {
  st: AiStatus;
  job: ReturnType<typeof useJob>;
  error: ForgeError | null;
  onStart: () => Promise<void>;
}) {
  if (job?.status === 'running') {
    const step = typeof job.detail['step'] === 'string' ? job.detail['step'] : '';
    const got = job.detail['downloaded_bytes'];
    const mb = typeof got === 'number' && got > 0 ? ` · ดาวน์โหลดแล้ว ${(got / 1024 ** 2).toFixed(0)} MB` : '';
    return (
      <div className="home__ai" data-testid="ai-installing">
        <span>
          กำลังติดตั้ง: {STEP_LABEL[step] ?? 'เริ่มต้น'}{' '}
          <span className="bt-num">
            {percent(job.progress, 0)}
            {mb}
          </span>
        </span>
        <progress value={job.progress} max={1} aria-label="ความคืบหน้าการติดตั้ง AI Engine" />
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          data-testid="ai-cancel"
          onClick={() => void call('job.cancel', { id: job.id })}
        >
          ยกเลิก
        </button>
      </div>
    );
  }
  if (st.installed) {
    return (
      <span data-testid="ai-installed">
        ติดตั้งแล้ว <span className="bt-badge bt-badge--success">{st.gpu ? 'รองรับ GPU NVIDIA' : 'CPU'}</span>
      </span>
    );
  }
  if (!st.can_install) {
    return (
      <span className="bt-caption" data-testid="ai-dev">
        รุ่นนักพัฒนา: ใช้ AI Engine จากโฟลเดอร์ 03-VISION-FORGE/engine
      </span>
    );
  }
  return (
    <div className="home__ai">
      <span data-testid="ai-missing">
        ยังไม่ได้ติดตั้ง (จำเป็นสำหรับ Train, Export และทดสอบโมเดล){' '}
        <span className="bt-caption">
          {st.gpu
            ? 'พบ GPU NVIDIA: ดาวน์โหลดประมาณ 2.5 GB ใช้พื้นที่ประมาณ 6 GB'
            : 'ไม่พบ GPU NVIDIA: ติดตั้งแบบ CPU ดาวน์โหลดประมาณ 300 MB'}
        </span>
      </span>
      <button
        type="button"
        className="bt-btn bt-btn--primary bt-btn--sm"
        data-testid="ai-install"
        onClick={() => void onStart()}
      >
        ติดตั้ง AI Engine
      </button>
      {error && (
        <p className="bt-alert bt-alert--danger" role="alert" data-testid="ai-error">
          {workErrorMessage(error)}
        </p>
      )}
    </div>
  );
}
