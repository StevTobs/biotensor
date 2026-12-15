/**
 * BT-04.06.11 Test Video, BT-04.06.12 Test Live Camera and BT-04.06.13 Inference Speed of an exported model.
 * Everything runs on this computer: frames go from the page to the main process and the local engine only.
 */
import { useEffect, useRef, useState } from 'react';
import type {
  Detection,
  ExportInfo,
  ForgeError,
  Prediction,
  SpeedResult,
  VideoTestResult,
} from '../../../shared/ipc';
import { formatDateTime } from '../license/messages';
import { useT } from '../i18n';
import { call, percent, useJob, workErrorMessage } from '../work/work';

export function SpeedTest({ info, onDone }: { info: ExportInfo; onDone: () => void }) {
  const tr = useT();
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [device, setDevice] = useState<'auto' | 'cpu'>('auto');
  const [last, setLast] = useState<SpeedResult | null>(null);
  useJob<SpeedResult>(jobId, (j) => {
    setJobId(null);
    if (j.status === 'failed' && j.error) setError(j.error);
    else if (j.status === 'completed' && j.result) {
      setLast(j.result);
      onDone();
    }
  });
  const shown = last ?? info.speed ?? null;

  const start = async () => {
    setError(null);
    const res = await call('export.speed', { name: info.name, device });
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };

  return (
    <div className="export__speed" data-testid="export-speed">
      <select
        className="bt-select bt-select--sm"
        value={device}
        aria-label={tr('อุปกรณ์ที่ใช้วัด', 'Device to measure')}
        onChange={(e) => {
          setDevice(e.target.value as 'auto' | 'cpu');
        }}
      >
        <option value="auto">{tr('GPU ถ้ามี', 'GPU if present')}</option>
        <option value="cpu">CPU</option>
      </select>
      <button
        type="button"
        className="bt-btn bt-btn--ghost bt-btn--sm"
        disabled={jobId !== null}
        onClick={() => void start()}
        data-testid="export-speed-run"
      >
        {jobId ? tr('กำลังวัด…', 'Measuring…') : tr('วัดความเร็ว (Inference Speed)', 'Measure inference speed')}
      </button>
      {shown && (
        <span className="bt-caption" data-testid="export-speed-result">
          {((s) =>
            tr(
              `${s.device_name}: เฉลี่ย ${s.mean_ms.toFixed(1)} ms/รูป (p95 ${s.p95_ms.toFixed(1)} ms) ≈ ${String(s.fps ?? '-')} FPS · ภาพ ${String(s.input[1])}×${String(s.input[0])} · ${String(s.runs)} ครั้ง${s.measured_at ? ` · ${formatDateTime(s.measured_at)}` : ''}`,
              `${s.device_name}: mean ${s.mean_ms.toFixed(1)} ms/image (p95 ${s.p95_ms.toFixed(1)} ms) ≈ ${String(s.fps ?? '-')} FPS · ${String(s.input[1])}×${String(s.input[0])} input · ${String(s.runs)} runs${s.measured_at ? ` · ${formatDateTime(s.measured_at)}` : ''}`,
            ))(shown)}
        </span>
      )}
      {error && (
        <span className="bt-caption bt-text-danger" role="alert">
          {workErrorMessage(error)}
        </span>
      )}
    </div>
  );
}

export function VideoTest({ name }: { name: string }) {
  const tr = useT();
  const [jobId, setJobId] = useState<string | null>(null);
  const [frames, setFrames] = useState(30);
  const [error, setError] = useState<ForgeError | null>(null);
  const job = useJob<VideoTestResult>(jobId);

  const start = async () => {
    setError(null);
    const res = await window.forge?.work.predictVideo(name, { frames, threshold: 0.5 });
    if (!res) return;
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };
  const r = job?.status === 'completed' ? job.result : null;

  return (
    <div className="export__video" data-testid="export-video">
      <label className="bt-caption">
        {tr('จำนวนเฟรม', 'Frames')}{' '}
        <select
          className="bt-select bt-select--sm"
          value={frames}
          onChange={(e) => {
            setFrames(Number(e.target.value));
          }}
        >
          {[10, 30, 60, 120].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>{' '}
      <button
        type="button"
        className="bt-btn bt-btn--secondary bt-btn--sm"
        disabled={job?.status === 'running'}
        onClick={() => void start()}
        data-testid="export-video-run"
      >
        {job?.status === 'running'
          ? tr(
              `กำลังทดสอบวิดีโอ… ${String(Math.round(job.progress * 100))}%`,
              `Testing video… ${String(Math.round(job.progress * 100))}%`,
            )
          : tr('ทดสอบกับวิดีโอ', 'Test with a video')}
      </button>
      {error && (
        <p className="bt-caption" role="alert">
          {workErrorMessage(error)}
        </p>
      )}
      {job?.status === 'failed' && job.error && (
        <p className="bt-caption" role="alert">
          {workErrorMessage(job.error)}
        </p>
      )}
      {r && (
        <div data-testid="export-video-result">
          <p className="bt-caption">
            {tr(
              `${r.video}: ทดสอบ ${String(r.frames.length)} เฟรมจาก ${String(r.total_frames)} (Confidence ≥ ${percent(r.threshold, 0)}) · พบ: `,
              `${r.video}: ${String(r.frames.length)} of ${String(r.total_frames)} frames tested (confidence ≥ ${percent(r.threshold, 0)}) · found: `,
            )}
            {Object.entries(r.counts)
              .map(([k, v]) => `${k} ${String(v)}`)
              .join(', ') || '-'}
          </p>
          <table className="bt-table bt-table--compact">
            <thead>
              <tr>
                <th scope="col">{tr('เวลา (วินาที)', 'Time (s)')}</th>
                <th scope="col">{tr('ผล', 'Result')}</th>
              </tr>
            </thead>
            <tbody>
              {r.frames.slice(0, 120).map((f) => (
                <tr key={f.frame}>
                  <td className="bt-num">{f.time_s.toFixed(1)}</td>
                  <td>
                    {f.error
                      ? tr('อ่านเฟรมไม่ได้', 'Unreadable frame')
                      : f.label
                        ? `${f.label.class ?? '?'} ${percent(f.label.score)}`
                        : f.objects && f.objects.length > 0
                          ? f.objects
                              .slice(0, 6)
                              .map((o) => `${o.class ?? '?'} ${percent(o.score, 0)}`)
                              .join(', ') + (f.objects.length > 6 ? ' …' : '')
                          : tr('ไม่พบวัตถุ', 'No objects')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** BT-04.06.12: camera preview; each test sends one still frame to the local engine. */
export function CameraTest({ exports, allowed }: { exports: ExportInfo[]; allowed: boolean }) {
  const tr = useT();
  const video = useRef<HTMLVideoElement | null>(null);
  const shot = useRef<HTMLCanvasElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [model, setModel] = useState('');
  const [on, setOn] = useState(false);
  const [auto, setAuto] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = model || exports[0]?.name || '';
  const job = useJob<{ predictions: Prediction[]; detections?: Detection[] }>(jobId);
  const busy = job?.status === 'running';

  const stop = () => {
    stream.current?.getTracks().forEach((t) => {
      t.stop();
    });
    stream.current = null;
    setOn(false);
    setAuto(false);
  };
  useEffect(() => stop, []);

  const startCamera = async () => {
    setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stream.current = s;
      // BT-06.02.19: unplugged camera / driver reset / another app took it -> stop cleanly and say so
      for (const t of s.getVideoTracks()) {
        t.addEventListener('ended', () => {
          if (stream.current !== s) return;
          stop();
          setError(
            tr(
              'กล้องหลุดหรือถูกโปรแกรมอื่นใช้งาน: ตรวจสายกล้องแล้วกด "เปิดกล้อง" อีกครั้ง ผลที่ได้ก่อนหน้ายังอยู่',
              'The camera was disconnected or taken by another program: check it, then press "Start camera" again. Earlier results are kept',
            ),
          );
        });
      }
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play();
      }
      setOn(true);
    } catch {
      setError(
        tr(
          'เปิดกล้องไม่ได้: ตรวจว่ามีกล้องและ Windows อนุญาตให้แอปใช้กล้อง (Settings > Privacy > Camera)',
          'Cannot open the camera: check that one is connected and Windows allows apps to use it (Settings > Privacy > Camera)',
        ),
      );
    }
  };

  const capture = async () => {
    const v = video.current;
    const c = shot.current;
    if (!v || !c || !chosen || v.videoWidth === 0) return;
    if (!stream.current?.getVideoTracks().some((t) => t.readyState === 'live')) return;
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')?.drawImage(v, 0, 0);
    const res = await window.forge?.work.predictFrame(chosen, c.toDataURL('image/jpeg', 0.9));
    if (!res) return;
    if (res.ok) setJobId(res.value.job_id);
    else setError(workErrorMessage(res.error));
  };

  // draw boxes over the captured frame when a result arrives
  useEffect(() => {
    const c = shot.current;
    const dets = job?.status === 'completed' ? job.result?.detections : undefined;
    if (!c || !dets) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.lineWidth = Math.max(2, c.width / 320);
    ctx.font = `${String(Math.max(12, c.width / 50))}px sans-serif`;
    for (const d of dets) {
      ctx.strokeStyle = '#39E6B0';
      ctx.strokeRect(d.box[0], d.box[1], d.box[2], d.box[3]);
      ctx.fillStyle = '#39E6B0';
      ctx.fillText(`${d.name} ${percent(d.score, 0)}`, d.box[0] + 2, Math.max(12, d.box[1] - 4));
    }
  }, [job]);

  // optional repeat: one frame every 3 s after the previous result
  useEffect(() => {
    if (!auto || !on || busy) return;
    const t = setTimeout(() => void capture(), 3000);
    return () => {
      clearTimeout(t);
    };
  });

  if (!allowed)
    return (
      <p className="bt-caption" data-testid="camera-locked">
        {tr(
          'ทดสอบกับกล้องสด (Live Camera) มีใน Vision Forge Professional',
          'Live camera testing is in Vision Forge Professional',
        )}
      </p>
    );
  if (exports.length === 0) return null;

  return (
    <div className="export__camera" data-testid="camera-test">
      <div className="annotate__nav">
        <select
          className="bt-select bt-select--sm"
          value={chosen}
          aria-label={tr('โมเดล', 'Model')}
          onChange={(e) => {
            setModel(e.target.value);
          }}
        >
          {exports.map((e) => (
            <option key={e.name} value={e.name}>
              {e.name}
            </option>
          ))}
        </select>
        {!on ? (
          <button
            type="button"
            className="bt-btn bt-btn--secondary bt-btn--sm"
            onClick={() => void startCamera()}
            data-testid="camera-start"
          >
            {tr('เปิดกล้อง', 'Start camera')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="bt-btn bt-btn--primary bt-btn--sm"
              disabled={busy}
              onClick={() => void capture()}
              data-testid="camera-capture"
            >
              {busy ? tr('กำลังทดสอบ…', 'Testing…') : tr('ถ่ายและทดสอบ', 'Capture and test')}
            </button>
            <label className="bt-check">
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => {
                  setAuto(e.target.checked);
                }}
              />
              {tr('ทดสอบซ้ำทุก 3 วินาที', 'Repeat every 3 s')}
            </label>
            <button
              type="button"
              className="bt-btn bt-btn--ghost bt-btn--sm"
              onClick={stop}
              data-testid="camera-stop"
            >
              {tr('ปิดกล้อง', 'Stop camera')}
            </button>
          </>
        )}
      </div>
      <div className="export__camera-view">
        <video
          ref={video}
          muted
          playsInline
          className={on ? '' : 'visually-hidden'}
          aria-label={tr('ภาพจากกล้อง', 'Camera preview')}
        />
        <canvas
          ref={shot}
          className="export__camera-shot"
          aria-label={tr('เฟรมที่ทดสอบล่าสุด', 'Last tested frame')}
        />
      </div>
      {job?.status === 'completed' && job.result && (
        <p className="bt-caption" aria-live="polite" data-testid="camera-result">
          {job.result.detections
            ? job.result.detections.length === 0
              ? tr('ไม่พบวัตถุที่ Confidence ≥ 50%', 'No objects at confidence ≥ 50%')
              : job.result.detections.map((d) => `${d.name} ${percent(d.score, 0)}`).join(', ')
            : job.result.predictions
                .slice(0, 3)
                .map((p) => `${p.name} ${percent(p.score)}`)
                .join(', ')}
        </p>
      )}
      {job?.status === 'failed' && job.error && (
        <p className="bt-caption" role="alert">
          {workErrorMessage(job.error)}
        </p>
      )}
      {error && (
        <p className="bt-caption" role="alert" data-testid="camera-error">
          {error}
        </p>
      )}
      <p className="bt-caption">
        {tr(
          'ภาพจากกล้องประมวลผลในเครื่องนี้เท่านั้น ไม่บันทึกลง Project และไม่ส่งออกนอกเครื่อง',
          'Camera frames are processed on this computer only; they are not saved in the project or sent anywhere',
        )}
      </p>
    </div>
  );
}
