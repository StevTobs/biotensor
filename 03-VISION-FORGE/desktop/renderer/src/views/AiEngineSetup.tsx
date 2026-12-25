import { useCallback, useEffect, useState } from 'react';
import type { AiStatus, ForgeError } from '../../../shared/ipc';
import { call, percent, useJob, useLoad, workErrorMessage } from '../work/work';
import { t, useT } from '../i18n';

/**
 * BT-06.03.03 AI Runtime Installation / BT-06.03.04 GPU Compatibility Check, on the Home page.
 * The installer is small; PyTorch and the AI engine are installed here on demand from the official PyTorch
 * servers (CUDA build when an NVIDIA driver is found). Nothing from the user's projects is uploaded.
 */
const stepLabel = (step: string): string | undefined =>
  ({
    venv: t('เตรียมพื้นที่', 'Preparing'),
    pack: t('ตรวจไฟล์ในชุดออฟไลน์', 'Checking the offline pack'),
    torch: t('ดาวน์โหลด PyTorch', 'Downloading PyTorch'),
    engine: t('ติดตั้ง BIOTENSOR AI Engine', 'Installing BIOTENSOR AI Engine'),
    verify: t('ตรวจสอบการติดตั้ง', 'Verifying installation'),
    weights: t('ดาวน์โหลดน้ำหนักโมเดลตั้งต้น', 'Downloading pretrained weights'),
    switch: t('กำลังเปิดใช้งาน', 'Activating'),
  })[step];

const aiStatus = () => call('ai.status', {});

export function AiEngineSetup({ onInstalled }: { onInstalled?: () => void }) {
  const { value: st, reload } = useLoad(aiStatus);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const installing = st?.installing ?? false;
  const tr = useT();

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

  // BT-06.03.09: no internet: install from an offline pack the IT team copied to this computer.
  const startOffline = async () => {
    setError(null);
    const res = await window.forge?.work.installAiOffline();
    if (!res) return; // dialog cancelled
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };

  // B-17: the engine of this app is being installed over the old one (started by the engine at start-up)
  const engineBusy = st?.engine === 'updating' || st?.engine === 'outdated' || st?.engine === 'damaged';
  useEffect(() => {
    if (!engineBusy) return;
    const timer = setInterval(reload, 2000);
    return () => {
      clearInterval(timer);
    };
  }, [engineBusy, reload]);
  const updateEngine = async () => {
    setError(null);
    const res = await call('ai.updateEngine', {});
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };

  if (!st) return <span className="bt-caption">{tr('กำลังตรวจ…', 'Checking…')}</span>;
  if (st.installed && job?.status !== 'running' && (engineBusy || st.engine === 'failed'))
    return <EngineUpdate st={st} error={error} onUpdate={updateEngine} />;
  return <AiEngineState st={st} job={job} error={error} onStart={start} onOffline={startOffline} />;
}

/** B-17: an app update brought a new AI engine; it replaces the installed one (offline, PyTorch stays). */
function EngineUpdate({
  st,
  error,
  onUpdate,
}: {
  st: AiStatus;
  error: ForgeError | null;
  onUpdate: () => Promise<void>;
}) {
  const tr = useT();
  if (st.engine !== 'failed')
    return (
      <span data-testid="ai-engine-updating">
        {tr(
          'กำลังอัปเดต AI Engine ให้ตรงกับแอปเวอร์ชันนี้… (ไม่ต้องดาวน์โหลด ใช้เวลาไม่กี่วินาที)',
          'Updating the AI Engine to match this app version… (no download, a few seconds)',
        )}
      </span>
    );
  const why = error ?? st.engine_error ?? null;
  return (
    <div className="home__ai" data-testid="ai-engine-failed">
      <span>
        {tr(
          'อัปเดต AI Engine ให้ตรงกับแอปเวอร์ชันนี้ไม่สำเร็จ จึงยังไม่ใช้ Engine เดิม (Project และข้อมูลไม่ได้รับผลกระทบ)',
          'Could not update the AI Engine to match this app version, so the old engine is not used (Projects and data are not affected)',
        )}
      </span>
      <button
        type="button"
        className="bt-btn bt-btn--primary bt-btn--sm"
        data-testid="ai-engine-retry"
        onClick={() => void onUpdate()}
      >
        {tr('ลองอัปเดตอีกครั้ง', 'Try the update again')}
      </button>
      {why && (
        <p className="bt-caption" role="alert">
          {workErrorMessage(why)}
        </p>
      )}
    </div>
  );
}

function AiEngineState({
  st,
  job,
  error,
  onStart,
  onOffline,
}: {
  st: AiStatus;
  job: ReturnType<typeof useJob>;
  error: ForgeError | null;
  onStart: () => Promise<void>;
  onOffline: () => Promise<void>;
}) {
  const tr = useT();
  if (job?.status === 'running') {
    const step = typeof job.detail['step'] === 'string' ? job.detail['step'] : '';
    const got = job.detail['downloaded_bytes'];
    const mb =
      typeof got === 'number' && got > 0
        ? tr(
            ` · ดาวน์โหลดแล้ว ${(got / 1024 ** 2).toFixed(0)} MB`,
            ` · ${(got / 1024 ** 2).toFixed(0)} MB downloaded`,
          )
        : '';
    return (
      <div className="home__ai" data-testid="ai-installing">
        <span>
          {tr('กำลังติดตั้ง:', 'Installing:')} {stepLabel(step) ?? tr('เริ่มต้น', 'Starting')}{' '}
          <span className="bt-num">
            {percent(job.progress, 0)}
            {mb}
          </span>
        </span>
        <progress
          value={job.progress}
          max={1}
          aria-label={tr('ความคืบหน้าการติดตั้ง AI Engine', 'AI Engine installation progress')}
        />
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          data-testid="ai-cancel"
          onClick={() => void call('job.cancel', { id: job.id })}
        >
          {tr('ยกเลิก', 'Cancel')}
        </button>
      </div>
    );
  }
  if (st.installed) {
    return (
      <span data-testid="ai-installed">
        {tr('ติดตั้งแล้ว', 'Installed')}{' '}
        <span className="bt-badge bt-badge--success">
          {st.gpu ? tr('รองรับ GPU NVIDIA', 'NVIDIA GPU supported') : 'CPU'}
        </span>
      </span>
    );
  }
  if (!st.can_install) {
    return (
      <span className="bt-caption" data-testid="ai-dev">
        {tr(
          'รุ่นนักพัฒนา: ใช้ AI Engine จากโฟลเดอร์ 03-VISION-FORGE/engine',
          'Developer build: uses the AI Engine from the 03-VISION-FORGE/engine folder',
        )}
      </span>
    );
  }
  return (
    <div className="home__ai">
      <span data-testid="ai-missing">
        {tr(
          'ยังไม่ได้ติดตั้ง (จำเป็นสำหรับ Train, Export และทดสอบโมเดล)',
          'Not installed (required for Training, Export and model testing)',
        )}{' '}
        <span className="bt-caption">
          {st.gpu
            ? tr(
                'พบ GPU NVIDIA: ดาวน์โหลดประมาณ 2.5 GB ใช้พื้นที่ประมาณ 6 GB',
                'NVIDIA GPU found: about 2.5 GB download, about 6 GB disk space',
              )
            : tr(
                'ไม่พบ GPU NVIDIA: ติดตั้งแบบ CPU ดาวน์โหลดประมาณ 300 MB',
                'No NVIDIA GPU found: CPU install, about 300 MB download',
              )}
        </span>
      </span>
      <button
        type="button"
        className="bt-btn bt-btn--primary bt-btn--sm"
        data-testid="ai-install"
        onClick={() => void onStart()}
      >
        {tr('ติดตั้ง AI Engine', 'Install AI Engine')}
      </button>
      <button
        type="button"
        className="bt-btn bt-btn--ghost bt-btn--sm"
        data-testid="ai-install-offline"
        title={tr(
          'สำหรับเครื่องที่ไม่มีอินเทอร์เน็ต: เลือกโฟลเดอร์ชุดออฟไลน์ที่ได้จากทีม IT หรือ BIOTENSOR',
          'For computers without internet: pick the offline pack folder from your IT team or BIOTENSOR',
        )}
        onClick={() => void onOffline()}
      >
        {tr('ติดตั้งจากชุดออฟไลน์', 'Install from offline pack')}
      </button>
      {error && (
        <p className="bt-alert bt-alert--danger" role="alert" data-testid="ai-error">
          {workErrorMessage(error)}
        </p>
      )}
    </div>
  );
}
