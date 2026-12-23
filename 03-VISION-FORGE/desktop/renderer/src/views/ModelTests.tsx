/**
 * BT-04.06.11 Test Video, BT-04.06.12 Test Live Camera and BT-04.06.13 Inference Speed of an exported model.
 * Everything runs on this computer: frames go from the page to the main process and the local engine only.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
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
import { MASK_COLORS, maskCss, maskImageUrl, maskPixels } from './maskOverlay';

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
  const [frames, setFrames] = useState(60);
  const [span, setSpan] = useState<number>(PREVIEW_SECONDS);
  const [clip, setClip] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const job = useJob<VideoTestResult>(jobId);

  const start = async () => {
    setError(null);
    const res = await window.forge?.work.predictVideo(name, {
      frames,
      threshold: 0.5,
      ...(span > 0 ? { seconds: span } : {}),
    });
    if (!res) return;
    if (res.ok) {
      setJobId(res.value.job_id);
      setClip(res.value.preview);
    } else setError(res.error);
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
      <label className="bt-caption">
        {tr('ช่วงที่ทดสอบ', 'Part tested')}{' '}
        <select
          className="bt-select bt-select--sm"
          value={span}
          data-testid="export-video-span"
          onChange={(e) => {
            setSpan(Number(e.target.value));
          }}
        >
          <option value={PREVIEW_SECONDS}>
            {tr(`${String(PREVIEW_SECONDS)} วินาทีแรก`, `First ${String(PREVIEW_SECONDS)} s`)}
          </option>
          <option value={60}>{tr('1 นาทีแรก', 'First minute')}</option>
          <option value={0}>{tr('ทั้งวิดีโอ', 'Whole video')}</option>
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
      {r &&
        jobId &&
        (clip ? (
          <VideoPlayback src={clip} result={r} jobId={jobId} />
        ) : (
          <FramePlayer jobId={jobId} result={r} />
        ))}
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
        </div>
      )}
    </div>
  );
}

const PREVIEW_SECONDS = 20;

type VideoFrameResult = VideoTestResult['frames'][number];
type FrameObject = NonNullable<VideoFrameResult['objects']>[number];

const ACCENT = 'var(--bt-color-accent, #22d3ee)';

/**
 * One tested frame's result over it, in the frame's pixels: boxes with Class and score, and for Instance
 * Segmentation the model's own masks (the first 10 objects, each box in its mask's colour). Masks of another
 * size than the frame are not drawn.
 */
function FrameMarks({ objects, w, h }: { objects: FrameObject[]; w: number; h: number }) {
  const shown = useMemo(() => objects.slice(0, 20), [objects]);
  const masks = useMemo(
    () =>
      shown
        .slice(0, MASK_COLORS.length)
        .map((o) => (o.mask?.size[0] === h && o.mask.size[1] === w ? o.mask : undefined)),
    [shown, w, h],
  );
  const maskUrl = useMemo(() => maskImageUrl(masks, w, h), [masks, w, h]);
  const stroke = Math.max(2, Math.round(Math.max(w, h) / 300));
  const font = Math.max(12, Math.round(Math.max(w, h) / 30));
  return (
    <svg viewBox={`0 0 ${String(w)} ${String(h)}`} aria-hidden="true">
      {maskUrl && (
        <image
          href={maskUrl}
          x={0}
          y={0}
          width={w}
          height={h}
          preserveAspectRatio="none"
          data-testid="export-video-masks"
          data-masks={masks.filter(Boolean).length}
        />
      )}
      {shown.map((o, i) => {
        const color = maskUrl && masks[i] ? maskCss(i) : ACCENT;
        return (
          <g key={i} data-mark={o.class ?? '?'}>
            <rect
              x={o.box[0]}
              y={o.box[1]}
              width={o.box[2]}
              height={o.box[3]}
              fill="none"
              stroke={color}
              strokeWidth={stroke}
            />
            <text
              x={o.box[0] + stroke}
              y={Math.max(font, o.box[1] - stroke)}
              fontSize={font}
              fill={color}
              paintOrder="stroke"
              stroke="#000"
              strokeWidth={stroke}
            >
              {o.class ?? '?'} {percent(o.score, 0)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** The result in force at time t: the last tested frame at or before t (the first one before that). */
export function frameAt(frames: VideoFrameResult[], t: number): VideoFrameResult | null {
  let hit: VideoFrameResult | null = frames[0] ?? null;
  for (const f of frames) {
    if (f.time_s <= t + 1e-3) hit = f;
    else break;
  }
  return hit;
}

/** Plays the tested video (the tested part only) with the model's result for the current moment drawn on it. */
function VideoPlayback({ src, result, jobId }: { src: string; result: VideoTestResult; jobId: string }) {
  const tr = useT();
  const ref = useRef<HTMLVideoElement | null>(null);
  const [t, setT] = useState(0);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const end = result.seconds ?? null;

  useEffect(() => {
    // smoother than timeupdate (~4 per second): follow the playhead every animation frame while playing
    let raf = 0;
    const tick = () => {
      const v = ref.current;
      if (v) {
        if (end !== null && v.currentTime >= end) {
          v.pause();
          v.currentTime = end;
        }
        setT(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [end]);

  // AVI / MKV / WMV ... cannot play in the app: play the tested frames with their result instead
  if (failed) return <FramePlayer jobId={jobId} result={result} />;
  const cur = frameAt(result.frames, t);
  return (
    <figure className="export__clip" data-testid="export-video-player">
      <div className="export__clip-frame">
        <video
          ref={ref}
          src={src}
          controls
          muted
          playsInline
          autoPlay
          onLoadedMetadata={(e) => {
            setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight });
          }}
          onError={() => {
            setFailed(true);
          }}
          onPlay={(e) => {
            if (end !== null && e.currentTarget.currentTime >= end - 0.05) e.currentTarget.currentTime = 0;
          }}
        />
        {size && cur?.objects && <FrameMarks objects={cur.objects} w={size.w} h={size.h} />}
        {cur && (cur.label || cur.error) && (
          <span className="export__preview-label" data-testid="export-video-label">
            {cur.error ? (
              tr('อ่านเฟรมไม่ได้', 'Unreadable frame')
            ) : (
              <>
                {cur.label?.class ?? '?'} <span className="bt-num">{percent(cur.label?.score ?? 0)}</span>
              </>
            )}
          </span>
        )}
      </div>
      <figcaption className="bt-caption">
        {end !== null
          ? tr(
              `เล่นช่วง ${String(end)} วินาทีแรกที่ทดสอบ · ผลที่แสดงมาจากเฟรมที่ทดสอบล่าสุด ณ เวลานั้น`,
              `Plays the first ${String(end)} s that were tested · the result shown is from the latest tested frame at that time`,
            )
          : tr(
              'ผลที่แสดงมาจากเฟรมที่ทดสอบล่าสุด ณ เวลานั้น',
              'The result shown is from the latest tested frame at that time',
            )}
      </figcaption>
    </figure>
  );
}

/** Frames shown per second while the frame player plays (the tested frames are spread over the video). */
const FRAME_PLAYER_FPS = 2;

/**
 * BT-04.06.11 for videos the app cannot play itself: the tested frames (kept by the host,
 * bt-image://preview/<job>/<n>) shown in order with the model's result drawn on each one.
 */
export function FramePlayer({ jobId, result }: { jobId: string; result: VideoTestResult }) {
  const tr = useT();
  const frames = result.frames.filter((f) => f.index !== undefined);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(true);
  // boxes follow the picture that has loaded, so they never sit on the frame before it
  const [shown, setShown] = useState<{ src: string; w: number; h: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const last = frames.length - 1;
  const at = Math.min(pos, Math.max(0, last));

  useEffect(() => {
    if (!playing || last < 1) return;
    const t = setInterval(() => {
      setPos((p) => (p >= last ? 0 : p + 1));
    }, 1000 / FRAME_PLAYER_FPS);
    return () => {
      clearInterval(t);
    };
  }, [playing, last]);

  const f = frames[at];
  if (!f || f.index === undefined)
    return (
      <p className="bt-caption" data-testid="export-video-noplay">
        {tr('ไม่มีเฟรมให้แสดง', 'No frames to show')}
      </p>
    );
  const src = `bt-image://preview/${jobId}/${String(f.index)}`;
  const size = shown?.src === src ? shown : null;
  const stop = () => {
    setPlaying(false);
  };

  return (
    <figure className="export__clip" data-testid="export-video-frames">
      <div className="export__clip-frame">
        {failed === src ? (
          <p className="bt-caption" role="alert">
            {tr('แสดงเฟรมนี้ไม่ได้', 'This frame cannot be shown')}
          </p>
        ) : (
          <img
            src={src}
            alt={tr(`เฟรมที่ทดสอบ ${String(at + 1)}`, `Tested frame ${String(at + 1)}`)}
            onLoad={(e) => {
              setShown({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
            }}
            onError={() => {
              setFailed(src);
            }}
          />
        )}
        {size && f.objects && <FrameMarks objects={f.objects} w={size.w} h={size.h} />}
        {size && (f.label || f.error) && (
          <span className="export__preview-label" data-testid="export-video-label">
            {f.error ? (
              tr('อ่านเฟรมไม่ได้', 'Unreadable frame')
            ) : (
              <>
                {f.label?.class ?? '?'} <span className="bt-num">{percent(f.label?.score ?? 0)}</span>
              </>
            )}
          </span>
        )}
      </div>
      <div className="export__frames-bar">
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          aria-label={tr('เฟรมก่อนหน้า', 'Previous frame')}
          disabled={at === 0}
          onClick={() => {
            stop();
            setPos(at - 1);
          }}
        >
          ◀
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--secondary bt-btn--sm"
          onClick={() => {
            setPlaying((p) => !p);
          }}
          data-testid="export-video-play"
        >
          {playing ? tr('หยุด', 'Pause') : tr('เล่น', 'Play')}
        </button>
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          aria-label={tr('เฟรมถัดไป', 'Next frame')}
          disabled={at >= last}
          onClick={() => {
            stop();
            setPos(at + 1);
          }}
        >
          ▶
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0, last)}
          value={at}
          aria-label={tr('เลือกเฟรม', 'Choose a frame')}
          onChange={(e) => {
            stop();
            setPos(Number(e.target.value));
          }}
        />
        <span className="bt-caption bt-num" data-testid="export-video-position">
          {tr(
            `${f.time_s.toFixed(1)} วินาที · เฟรม ${String(at + 1)}/${String(frames.length)}`,
            `${f.time_s.toFixed(1)} s · frame ${String(at + 1)}/${String(frames.length)}`,
          )}
        </span>
      </div>
      <figcaption className="bt-caption">
        {tr(
          'วิดีโอนี้เล่นในโปรแกรมไม่ได้ (เล่นได้: MP4 H.264, WebM) จึงแสดงเฟรมที่ทดสอบพร้อมผลทีละเฟรม',
          'This video cannot be played in the app (playable: MP4 H.264, WebM), so the tested frames are shown one by one with their result',
        )}
      </figcaption>
    </figure>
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

  // draw the result over the captured frame when it arrives: Instance Segmentation masks first (the model's own,
  // in the frame's pixels, first 10 objects), then the boxes, each in its mask's colour
  useEffect(() => {
    const c = shot.current;
    const dets = job?.status === 'completed' ? job.result?.detections : undefined;
    if (!c || !dets) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const masks = dets
      .slice(0, MASK_COLORS.length)
      .map((d) => (d.mask?.size[0] === c.height && d.mask.size[1] === c.width ? d.mask : undefined));
    const drawn = masks.filter(Boolean).length;
    if (drawn > 0) {
      const layer = document.createElement('canvas');
      layer.width = c.width;
      layer.height = c.height;
      layer
        .getContext('2d')
        ?.putImageData(new ImageData(maskPixels(masks, c.width, c.height), c.width, c.height), 0, 0);
      ctx.drawImage(layer, 0, 0);
    }
    c.dataset['masks'] = String(drawn);
    ctx.lineWidth = Math.max(2, c.width / 320);
    ctx.font = `${String(Math.max(12, c.width / 50))}px sans-serif`;
    dets.forEach((d, i) => {
      const color = masks[i] ? maskCss(i) : '#39E6B0';
      ctx.strokeStyle = color;
      ctx.strokeRect(d.box[0], d.box[1], d.box[2], d.box[3]);
      ctx.fillStyle = color;
      ctx.fillText(`${d.name} ${percent(d.score, 0)}`, d.box[0] + 2, Math.max(12, d.box[1] - 4));
    });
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
