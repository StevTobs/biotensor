/**
 * Runtime Player (BT-05): open a Deployment Package, run it on a picture, folder, video, USB camera or RTSP
 * camera, see the results live, adjust the confidence, save the picture, export CSV / JSON.
 * Everything runs on this computer; the page talks only to the main process (window.runtime).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Device,
  Frame,
  Hello,
  InferResult,
  LicenceInfo,
  ModelInfo,
  Result,
  RuntimeBridge,
  RuntimeError,
  RuntimeEvent,
} from '../../shared/ipc';
import { errorText, STATE_TH, TASK_TH } from './messages';
import { drawOverlay, summarize, visible } from './overlay';
import { SettingsPanel } from './SettingsPanel';

type SourceKind = 'image' | 'folder' | 'video' | 'webcam' | 'rtsp';
type StreamState = 'idle' | 'running' | 'reconnecting' | 'ended' | 'stopped' | 'error';

const SOURCES: { kind: SourceKind; label: string }[] = [
  { kind: 'image', label: 'ภาพ' },
  { kind: 'folder', label: 'โฟลเดอร์' },
  { kind: 'video', label: 'วิดีโอ' },
  { kind: 'webcam', label: 'Webcam' },
  { kind: 'rtsp', label: 'RTSP Camera' },
];

function bridge(): RuntimeBridge | undefined {
  return (window as unknown as { runtime?: RuntimeBridge }).runtime;
}

export function App(): React.JSX.Element {
  const rt = bridge();
  const [hello, setHello] = useState<Hello | null>(null);
  const [licence, setLicence] = useState<LicenceInfo | null>(null);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [device, setDevice] = useState<Device>('auto');
  const [source, setSource] = useState<SourceKind>('image');
  const [threshold, setThreshold] = useState(0.5);
  const [every, setEvery] = useState(1);
  const [cameraIndex, setCameraIndex] = useState(0);
  const [cameras, setCameras] = useState<number[] | null>(null);
  const [rtspUrl, setRtspUrl] = useState('');
  const [frame, setFrame] = useState<Frame | null>(null);
  const [result, setResult] = useState<InferResult | null>(null);
  const [stream, setStream] = useState<StreamState>('idle');
  const [streamInfo, setStreamInfo] = useState('');
  const [fps, setFps] = useState(0);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hostState, setHostState] = useState<string>('starting');
  const [showSettings, setShowSettings] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const report = useCallback((e: RuntimeError) => {
    setError(errorText(e));
  }, []);

  const refreshHello = useCallback(async () => {
    if (!rt) return;
    const r = await rt.call<Hello>('hello');
    if (r.ok) {
      setHello(r.value);
      setLicence(r.value.licence);
      setModel(r.value.model);
    } else report(r.error);
  }, [rt, report]);

  useEffect(() => {
    if (!rt) return;
    let alive = true;
    void rt.call<Hello>('hello').then((r) => {
      if (!alive) return;
      if (r.ok) {
        setHello(r.value);
        setLicence(r.value.licence);
        setModel(r.value.model);
      } else report(r.error);
    });
    return () => {
      alive = false;
    };
  }, [rt, report]);

  useEffect(() => {
    if (!rt) return;
    return rt.onEvent((e: RuntimeEvent) => {
      if (e.method === 'stream.frame') {
        setFrame(e.params.frame);
        setResult(e.params.result);
        setFps(e.params.fps);
        setCount(e.params.count);
      } else if (e.method === 'stream.status') {
        const p = e.params;
        if (p.state === 'skipped') {
          setNotice(`ข้ามไฟล์ที่อ่านไม่ได้: ${p.name ?? ''}`);
          return;
        }
        setStream(p.state);
        if (p.state === 'reconnecting') setStreamInfo(`สัญญาณหลุด กำลังเชื่อมต่อใหม่ใน ${p.retry_in_s ?? 1} วินาที`);
        else if (p.state === 'running') setStreamInfo('กำลังประมวลผล');
        else if (p.state === 'ended') setStreamInfo(`จบแล้ว ${p.count ?? 0} ภาพ`);
        else if (p.state === 'stopped') setStreamInfo('หยุดแล้ว');
        else {
          setStreamInfo('หยุดเพราะเกิดข้อผิดพลาด');
          if (p.code) setError(errorText({ code: p.code, message: p.message ?? '' }));
        }
      } else if (e.method === 'host.state') {
        setHostState(e.params.state);
        if (e.params.state === 'stopped' || e.params.state === 'failed') {
          setStream((s) => (s === 'running' || s === 'reconnecting' ? 'stopped' : s));
        }
      }
    });
  }, [rt]);

  // draw the frame + overlay whenever something on screen changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frame || !result) return;
    const img = imgRef.current ?? new Image();
    imgRef.current = img;
    let cancelled = false;
    img.onload = () => {
      if (cancelled) return;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      drawOverlay(ctx, result, threshold, model?.class_colors ?? {}, model?.task ?? 'detection');
    };
    img.src = `data:image/jpeg;base64,${frame.jpeg}`;
    return () => {
      cancelled = true;
    };
  }, [frame, result, threshold, model]);

  const shown = useMemo(() => (result ? visible(result.results, threshold) : []), [result, threshold]);
  const summary = useMemo(() => summarize(shown), [shown]);
  const live = stream === 'running' || stream === 'reconnecting';

  async function act<T>(
    label: string,
    fn: () => Promise<Result<T> | { ok: false; cancelled: true } | undefined>,
  ): Promise<T | null> {
    setError(null);
    setNotice(null);
    setBusy(label);
    try {
      const r = await fn();
      if (!r) return null;
      if (r.ok) return r.value;
      if ('cancelled' in r) return null;
      report(r.error);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function openModel(): Promise<void> {
    if (!rt) return;
    const info = await act('model', () => rt.action<ModelInfo>({ type: 'openModel', device }));
    if (info) {
      setModel(info);
      setThreshold(info.default_threshold);
      setFrame(null);
      setResult(null);
      setStream('idle');
      setCount(0);
    }
  }

  async function closeModel(): Promise<void> {
    if (!rt) return;
    await act('model', () => rt.call('model.close'));
    setModel(null);
    setFrame(null);
    setResult(null);
    setStream('idle');
  }

  async function start(): Promise<void> {
    if (!rt) return;
    if (source === 'image') {
      const r = await act('run', () =>
        rt.action<{ frame: Frame; result: InferResult }>({ type: 'inferImage' }),
      );
      if (r) {
        setFrame(r.frame);
        setResult(r.result);
        setCount((c) => c + 1);
        setStream('idle');
      }
      return;
    }
    const action =
      source === 'folder'
        ? ({ type: 'startFolder', every } as const)
        : source === 'video'
          ? ({ type: 'startVideo', every } as const)
          : source === 'webcam'
            ? ({ type: 'startWebcam', index: cameraIndex, every } as const)
            : ({ type: 'startRtsp', url: rtspUrl, every } as const);
    if (source === 'rtsp' && !/^(rtsps?|https?):\/\/\S+$/i.test(rtspUrl.trim())) {
      setError('ใส่ที่อยู่กล้องที่ขึ้นต้นด้วย rtsp:// rtsps:// http:// หรือ https://');
      return;
    }
    const r = await act('run', () => rt.action<{ stream_id: string }>(action));
    if (r) {
      setStream('running');
      setStreamInfo('กำลังเริ่ม');
      setCount(0);
    }
  }

  async function stop(): Promise<void> {
    if (!rt) return;
    await act('stop', () => rt.call('stream.stop'));
  }

  async function findCameras(): Promise<void> {
    if (!rt) return;
    const r = await act('cameras', () => rt.call<{ cameras: number[] }>('camera.list'));
    if (r) {
      setCameras(r.cameras);
      if (r.cameras.length && !r.cameras.includes(cameraIndex)) setCameraIndex(r.cameras[0] ?? 0);
    }
  }

  async function exportResults(format: 'csv' | 'json'): Promise<void> {
    if (!rt) return;
    const r = await act('export', () =>
      rt.action<{ items: number; results: number; file: string }>({
        type: 'exportResults',
        format,
        threshold,
      }),
    );
    if (r) setNotice(`บันทึก ${r.file} แล้ว (${r.items} ภาพ, ${r.results} ผลลัพธ์)`);
  }

  async function saveImage(): Promise<void> {
    if (!rt) return;
    const r = await act('save', () => rt.action<{ file: string }>({ type: 'saveImage', threshold }));
    if (r) setNotice(`บันทึกภาพ ${r.file} แล้ว`);
  }

  if (!rt) {
    return (
      <main className="rp-fatal">
        <p>หน้านี้ต้องเปิดจากโปรแกรม BIOTENSOR Vision Runtime</p>
      </main>
    );
  }

  const edition = licence?.edition === 'pro' ? 'Runtime Pro' : 'Runtime Free';

  return (
    <div className="rp-shell">
      <header className="rp-header">
        <div className="rp-brand">
          <span className="rp-brand__name">BIOTENSOR Vision Runtime</span>
          <span className="bt-caption">v{hello?.version ?? '…'}</span>
        </div>
        <div className="rp-header__right">
          <span
            className={`bt-badge ${licence?.edition === 'pro' ? 'bt-badge--success' : ''}`}
            data-testid="edition"
          >
            {edition}
          </span>
          <span className="bt-caption" data-testid="offline-note">
            ประมวลผลในเครื่องนี้ ไม่ส่งภาพออก
          </span>
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => {
              setShowSettings(true);
            }}
          >
            License และ GPU
          </button>
        </div>
      </header>

      {hostState === 'failed' || hostState === 'unavailable' ? (
        <div className="rp-alert rp-alert--danger" role="alert">
          {errorText({ code: 'BT-RUN-0001', message: '' })}
        </div>
      ) : null}
      {licence?.free_requires_activation && licence.state !== 'active' && licence.state !== 'grace' ? (
        <div className="rp-alert rp-alert--warning" role="status">
          การติดตั้งนี้ต้อง activate ก่อนใช้งาน เปิด "License และ GPU" เพื่อเข้าสู่ระบบ
        </div>
      ) : null}
      {error ? (
        <div className="rp-alert rp-alert--danger" role="alert" data-testid="error">
          {error}
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => {
              setError(null);
            }}
          >
            ปิด
          </button>
        </div>
      ) : null}
      {notice ? (
        <div className="rp-alert" role="status" data-testid="notice">
          {notice}
        </div>
      ) : null}

      <div className="rp-body">
        <aside className="rp-side">
          <section className="rp-card" aria-label="โมเดล">
            <h2 className="bt-h3">1. โมเดล</h2>
            {model ? (
              <div className="rp-model" data-testid="model-info">
                <strong>{model.name}</strong>
                <span className="bt-caption">
                  v{model.version} · {TASK_TH[model.task] ?? model.task}
                </span>
                <span className="bt-caption">
                  {model.classes.length} classes · {model.format.toUpperCase()} {model.precision} ·{' '}
                  <span data-testid="backend">{model.backend}</span>
                </span>
                <span className="bt-caption">
                  ลายเซ็น:{' '}
                  {model.signature === 'trusted'
                    ? 'ตรวจแล้ว ผู้เซ็นที่เชื่อถือ'
                    : model.signature === 'unsigned'
                      ? 'ไม่มีลายเซ็น'
                      : 'มีลายเซ็น แต่ไม่รู้จักผู้เซ็น'}
                </span>
              </div>
            ) : (
              <p className="bt-help">เปิดไฟล์ Deployment Package (.btpkg) ที่ export จาก Vision Forge</p>
            )}
            <label className="bt-field">
              <span className="bt-label">อุปกรณ์ประมวลผล</span>
              <select
                className="bt-select"
                value={device}
                onChange={(e) => {
                  setDevice(e.target.value as Device);
                }}
                disabled={live}
                data-testid="device"
              >
                <option value="auto">อัตโนมัติ</option>
                <option value="cpu">CPU</option>
                <option value="gpu" disabled={!hello?.gpu_build}>
                  GPU {hello?.gpu_build ? '' : '(ยังไม่ได้ติดตั้ง GPU pack)'}
                </option>
              </select>
            </label>
            <div className="rp-row">
              <button
                type="button"
                className="bt-btn bt-btn--primary"
                onClick={() => void openModel()}
                disabled={busy !== null || live}
                aria-busy={busy === 'model'}
              >
                {model ? 'เปิดโมเดลอื่น' : 'เปิดโมเดล'}
              </button>
              {model ? (
                <button
                  type="button"
                  className="bt-btn bt-btn--ghost"
                  onClick={() => void closeModel()}
                  disabled={busy !== null}
                >
                  ปิดโมเดล
                </button>
              ) : null}
            </div>
            {model && device !== model.device ? (
              <p className="bt-help">เปลี่ยนอุปกรณ์แล้ว เปิดโมเดลอีกครั้งเพื่อใช้</p>
            ) : null}
          </section>

          <section className="rp-card" aria-label="แหล่งภาพ">
            <h2 className="bt-h3">2. แหล่งภาพ</h2>
            <div className="rp-tabs" role="tablist">
              {SOURCES.map((s) => (
                <button
                  key={s.kind}
                  type="button"
                  role="tab"
                  aria-selected={source === s.kind}
                  className={`rp-tab ${source === s.kind ? 'rp-tab--on' : ''}`}
                  onClick={() => {
                    setSource(s.kind);
                  }}
                  disabled={live}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {source === 'webcam' ? (
              <div className="rp-row">
                <label className="bt-field">
                  <span className="bt-label">กล้องหมายเลข</span>
                  <input
                    className="bt-input"
                    type="number"
                    min={0}
                    max={15}
                    value={cameraIndex}
                    onChange={(e) => {
                      setCameraIndex(Math.max(0, Math.min(15, Number(e.target.value) || 0)));
                    }}
                    data-testid="camera-index"
                  />
                </label>
                <button
                  type="button"
                  className="bt-btn bt-btn--secondary bt-btn--sm"
                  onClick={() => void findCameras()}
                  disabled={busy !== null || live}
                >
                  ค้นหากล้อง
                </button>
              </div>
            ) : null}
            {source === 'webcam' && cameras ? (
              <p className="bt-help">{cameras.length ? `พบกล้อง: ${cameras.join(', ')}` : 'ไม่พบกล้องที่ต่ออยู่'}</p>
            ) : null}
            {source === 'rtsp' ? (
              <label className="bt-field">
                <span className="bt-label">ที่อยู่กล้อง</span>
                <input
                  className="bt-input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="rtsp://user:pass@192.168.1.10:554/stream"
                  value={rtspUrl}
                  onChange={(e) => {
                    setRtspUrl(e.target.value);
                  }}
                  data-testid="rtsp-url"
                />
                <span className="bt-help">ซ่อนไว้เพราะอาจมีรหัสผ่าน โปรแกรมไม่บันทึกที่อยู่นี้ลง log</span>
              </label>
            ) : null}
            {source !== 'image' ? (
              <label className="bt-field">
                <span className="bt-label">ประมวลผลทุก ๆ กี่เฟรม / ภาพ</span>
                <input
                  className="bt-input"
                  type="number"
                  min={1}
                  max={1000}
                  value={every}
                  onChange={(e) => {
                    setEvery(Math.max(1, Math.min(1000, Number(e.target.value) || 1)));
                  }}
                  disabled={live}
                />
              </label>
            ) : null}
            <div className="rp-row">
              {live ? (
                <button
                  type="button"
                  className="bt-btn bt-btn--danger"
                  onClick={() => void stop()}
                  data-testid="stop"
                >
                  หยุด
                </button>
              ) : (
                <button
                  type="button"
                  className="bt-btn bt-btn--primary"
                  onClick={() => void start()}
                  disabled={!model || busy !== null}
                  aria-busy={busy === 'run'}
                  data-testid="start"
                >
                  {source === 'image'
                    ? 'เลือกภาพและรัน'
                    : source === 'folder' || source === 'video'
                      ? 'เลือกไฟล์และเริ่ม'
                      : 'เริ่ม'}
                </button>
              )}
            </div>
          </section>

          <section className="rp-card" aria-label="ความมั่นใจ">
            <h2 className="bt-h3">3. ความมั่นใจขั้นต่ำ</h2>
            <input
              type="range"
              min={0.05}
              max={0.99}
              step={0.01}
              value={threshold}
              onChange={(e) => {
                setThreshold(Number(e.target.value));
              }}
              aria-label="Confidence threshold"
              data-testid="threshold"
              className="rp-range"
            />
            <span className="bt-num" data-testid="threshold-value">
              {(threshold * 100).toFixed(0)}%
            </span>
            {model ? (
              <p className="bt-help">ค่าที่ตั้งไว้ในโมเดล {(model.default_threshold * 100).toFixed(0)}%</p>
            ) : null}
          </section>

          <section className="rp-card" aria-label="บันทึกผล">
            <h2 className="bt-h3">4. บันทึกผล</h2>
            <div className="rp-row rp-row--wrap">
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                onClick={() => void saveImage()}
                disabled={!result || busy !== null}
              >
                บันทึกภาพผลลัพธ์
              </button>
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                onClick={() => void exportResults('csv')}
                disabled={count === 0 || busy !== null}
                data-testid="export-csv"
              >
                Export CSV
              </button>
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                onClick={() => void exportResults('json')}
                disabled={count === 0 || busy !== null}
              >
                Export JSON
              </button>
            </div>
            <p className="bt-help">Export ใช้ผลทุกภาพตั้งแต่เปิดโมเดล ตามความมั่นใจที่ตั้งไว้ตอนกด</p>
          </section>
        </aside>

        <main className="rp-main">
          <div className="rp-viewer" data-testid="viewer">
            {frame ? (
              <canvas ref={canvasRef} className="rp-canvas" aria-label="ภาพพร้อมผลลัพธ์" />
            ) : (
              <p className="rp-empty">{model ? 'เลือกแหล่งภาพแล้วกดเริ่ม' : 'เริ่มจากเปิดโมเดล'}</p>
            )}
          </div>
          <div className="rp-stats" data-testid="stats">
            {stream !== 'idle' ? <span data-testid="stream-state">{streamInfo}</span> : null}
            {live ? <span className="bt-num">{fps.toFixed(1)} FPS</span> : null}
            {result ? <span className="bt-num">{result.timing_ms.total.toFixed(0)} ms/ภาพ</span> : null}
            <span className="bt-num">{count} ภาพ</span>
            {result ? <span className="bt-caption">{result.image_name}</span> : null}
          </div>
          <section className="rp-results" aria-label="ผลลัพธ์">
            {result ? (
              shown.length ? (
                <table className="rp-table" data-testid="results">
                  <thead>
                    <tr>
                      <th>Class</th>
                      <th>จำนวน</th>
                      <th>ความมั่นใจสูงสุด</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((s) => (
                      <tr key={s.label}>
                        <td>{s.label}</td>
                        <td className="bt-num">{s.count}</td>
                        <td className="bt-num">{(s.best * 100).toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="bt-help" data-testid="no-results">
                  ไม่มีผลลัพธ์ที่ความมั่นใจถึง {(threshold * 100).toFixed(0)}%
                </p>
              )
            ) : null}
          </section>
        </main>
      </div>

      {showSettings ? (
        <SettingsPanel
          rt={rt}
          licence={licence}
          stateText={STATE_TH}
          onClose={() => {
            setShowSettings(false);
          }}
          onLicence={(l) => {
            setLicence(l);
          }}
          onRestarted={() => {
            setModel(null);
            setFrame(null);
            setResult(null);
            void refreshHello();
          }}
        />
      ) : null}
    </div>
  );
}
