/**
 * Runtime Pro licence (sign in → pick a Vision Runtime licence → activate on this computer) and the GPU pack.
 * The password goes to the main process once and is never kept in the page after the request.
 */
import { useEffect, useState } from 'react';
import type { GpuStatus, LicenceInfo, LicenceRow, RuntimeBridge, RuntimeEvent } from '../../shared/ipc';
import { errorText } from './messages';

interface Props {
  rt: RuntimeBridge;
  licence: LicenceInfo | null;
  stateText: Record<string, string>;
  onClose: () => void;
  onLicence: (l: LicenceInfo) => void;
  onRestarted: () => void;
}

export function SettingsPanel({
  rt,
  licence,
  stateText,
  onClose,
  onLicence,
  onRestarted,
}: Props): React.JSX.Element {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rows, setRows] = useState<LicenceRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [gpu, setGpu] = useState<GpuStatus | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [needsRestart, setNeedsRestart] = useState(false);

  useEffect(() => {
    void rt.call<GpuStatus>('gpu.status').then((r) => {
      if (r.ok) setGpu(r.value);
    });
    return rt.onEvent((e: RuntimeEvent) => {
      if (e.method === 'gpu.progress') setProgress(e.params.percent);
    });
  }, [rt]);

  async function run<T>(
    label: string,
    fn: () => Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>,
  ): Promise<T | null> {
    setBusy(label);
    setMsg(null);
    try {
      const r = await fn();
      if (r.ok) return r.value;
      setMsg(errorText(r.error));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function signIn(): Promise<void> {
    const r = await run('signin', () =>
      rt.call<{ licenses: LicenceRow[] }>('license.sign_in', { email: email.trim(), password }),
    );
    setPassword('');
    if (r) {
      setRows(r.licenses);
      if (!r.licenses.length)
        setMsg('บัญชีนี้ยังไม่มี License ของ Vision Runtime (Runtime Free ใช้ได้โดยไม่ต้องมี License)');
    }
  }

  async function activate(id: string): Promise<void> {
    const r = await run('activate', () => rt.call<LicenceInfo>('license.activate', { license_id: id }));
    if (r) {
      onLicence(r);
      setRows(null);
      setMsg('Activate บนเครื่องนี้แล้ว');
    }
  }

  async function simple(method: 'license.refresh' | 'license.deactivate', done: string): Promise<void> {
    const r = await run(method, () => rt.call<LicenceInfo>(method));
    if (r) {
      onLicence(r);
      setMsg(done);
    }
  }

  async function installGpu(): Promise<void> {
    setProgress(0);
    const r = await run('gpu', () => rt.call<{ installed: boolean }>('gpu.install'));
    setProgress(null);
    if (r?.installed) {
      setNeedsRestart(true);
      setMsg('ติดตั้ง GPU pack แล้ว กด "เริ่ม Runtime ใหม่" เพื่อใช้งาน');
      const s = await rt.call<GpuStatus>('gpu.status');
      if (s.ok) setGpu(s.value);
    }
  }

  async function removeGpu(): Promise<void> {
    const r = await run('gpu', () => rt.call<{ installed: boolean }>('gpu.remove'));
    if (r) {
      setNeedsRestart(true);
      setMsg('ลบ GPU pack แล้ว กด "เริ่ม Runtime ใหม่" เพื่อกลับไปใช้ CPU');
      const s = await rt.call<GpuStatus>('gpu.status');
      if (s.ok) setGpu(s.value);
    }
  }

  async function restart(): Promise<void> {
    const r = await run('restart', () =>
      rt
        .action<{ restarted: boolean }>({ type: 'restartHost' })
        .then((x) =>
          'cancelled' in x ? { ok: false as const, error: { code: 'BT-RUN-0001', message: '' } } : x,
        ),
    );
    if (r) {
      setNeedsRestart(false);
      setMsg('เริ่ม Runtime ใหม่แล้ว เปิดโมเดลอีกครั้ง');
      onRestarted();
      const s = await rt.call<GpuStatus>('gpu.status');
      if (s.ok) setGpu(s.value);
    }
  }

  const activated = licence?.state === 'active' || licence?.state === 'grace';

  return (
    <div className="rp-overlay" role="dialog" aria-modal="true" aria-label="License และ GPU">
      <div className="rp-dialog">
        <div className="rp-dialog__head">
          <h2 className="bt-h2">License และ GPU</h2>
          <button type="button" className="bt-btn bt-btn--ghost bt-btn--sm" onClick={onClose}>
            ปิด
          </button>
        </div>
        {msg ? (
          <div className="rp-alert" role="status" data-testid="settings-msg">
            {msg}
          </div>
        ) : null}

        <section className="rp-card">
          <h3 className="bt-h3">License</h3>
          <p data-testid="licence-state">
            {licence?.edition === 'pro' ? 'Runtime Pro' : 'Runtime Free'} ·{' '}
            {stateText[licence?.state ?? 'not_activated'] ?? licence?.state}
            {licence?.expires_at
              ? ` · lease ถึง ${new Date(licence.expires_at).toLocaleDateString('th-TH')}`
              : ''}
          </p>
          <p className="bt-help">
            Runtime Free ใช้ได้ทันทีโดยไม่ต้องมีบัญชี ทำงานแบบออฟไลน์ได้ทั้งหมด Runtime Pro (หลายโมเดล, REST API,
            automation) ต้อง activate หนึ่งครั้ง แล้วใช้งานออฟไลน์ได้จนถึงวันที่ lease หมด
          </p>
          {licence && !licence.configured ? (
            <p className="bt-help">สำเนานี้ไม่ได้ตั้งค่า License Server</p>
          ) : activated ? (
            <div className="rp-row">
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                onClick={() => void simple('license.refresh', 'ตรวจสิทธิ์กับ server แล้ว')}
                disabled={busy !== null}
              >
                ตรวจสิทธิ์ตอนนี้
              </button>
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                onClick={() => void simple('license.deactivate', 'ยกเลิกการใช้งานบนเครื่องนี้แล้ว')}
                disabled={busy !== null}
              >
                ยกเลิกบนเครื่องนี้ (ย้ายเครื่อง)
              </button>
            </div>
          ) : (
            <form
              className="rp-form"
              onSubmit={(e) => {
                e.preventDefault();
                void signIn();
              }}
            >
              <label className="bt-field">
                <span className="bt-label">อีเมล</span>
                <input
                  className="bt-input"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                  }}
                  data-testid="email"
                />
              </label>
              <label className="bt-field">
                <span className="bt-label">รหัสผ่าน</span>
                <input
                  className="bt-input"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                  }}
                  data-testid="password"
                />
              </label>
              <button
                type="submit"
                className="bt-btn bt-btn--primary bt-btn--sm"
                disabled={!email || !password || busy !== null}
                aria-busy={busy === 'signin'}
              >
                เข้าสู่ระบบเพื่อ activate Runtime Pro
              </button>
            </form>
          )}
          {rows?.length ? (
            <ul className="rp-list" data-testid="licence-rows">
              {rows.map((r) => (
                <li key={r.license_id}>
                  <span>
                    {r.edition ?? 'license'} · {r.status ?? ''} · seat {r.seats_used ?? 0}/{r.seats ?? '?'}
                    {r.expires_at ? ` · ถึง ${new Date(r.expires_at).toLocaleDateString('th-TH')}` : ''}
                  </span>
                  <button
                    type="button"
                    className="bt-btn bt-btn--primary bt-btn--sm"
                    onClick={() => void activate(r.license_id)}
                    disabled={busy !== null}
                  >
                    Activate บนเครื่องนี้
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="rp-card">
          <h3 className="bt-h3">GPU (NVIDIA)</h3>
          {gpu ? (
            <>
              <p data-testid="gpu-state">
                {gpu.active
                  ? 'กำลังใช้ GPU pack'
                  : gpu.installed
                    ? 'ติดตั้ง GPU pack แล้ว (ยังไม่ได้เริ่มใช้)'
                    : 'ใช้ CPU'}
                {gpu.version ? ` · onnxruntime-gpu ${gpu.version}` : ''}
              </p>
              {!gpu.nvidia_driver ? (
                <p className="bt-help">ไม่พบ driver ของ NVIDIA เครื่องนี้ใช้ CPU ได้ตามปกติ</p>
              ) : !gpu.installed ? (
                <>
                  <p className="bt-help">
                    พบการ์ด NVIDIA ติดตั้ง GPU pack (onnxruntime-gpu + CUDA / cuDNN จาก PyPI ประมาณ 1.8 GB
                    ต้องใช้อินเทอร์เน็ตครั้งเดียว) เพื่อให้โมเดลรันเร็วขึ้น ไม่ส่งข้อมูลใด ๆ ของคุณออกไป
                  </p>
                  <button
                    type="button"
                    className="bt-btn bt-btn--primary bt-btn--sm"
                    onClick={() => void installGpu()}
                    disabled={!gpu.can_install || busy !== null}
                    aria-busy={busy === 'gpu'}
                  >
                    ติดตั้ง GPU pack
                  </button>
                  {progress !== null ? <progress max={100} value={progress} aria-label="ความคืบหน้า" /> : null}
                </>
              ) : (
                <button
                  type="button"
                  className="bt-btn bt-btn--ghost bt-btn--sm"
                  onClick={() => void removeGpu()}
                  disabled={busy !== null}
                >
                  ลบ GPU pack (กลับไปใช้ CPU)
                </button>
              )}
              {needsRestart ? (
                <button
                  type="button"
                  className="bt-btn bt-btn--primary bt-btn--sm"
                  onClick={() => void restart()}
                  disabled={busy !== null}
                >
                  เริ่ม Runtime ใหม่
                </button>
              ) : null}
            </>
          ) : (
            <p className="bt-help">กำลังตรวจ…</p>
          )}
        </section>
      </div>
    </div>
  );
}
