/**
 * Decides what the user sees from the licence state (BT-04.01.02):
 * - checking: a short "checking licence" screen
 * - engine not answering and no status yet: the engine problem screen with a retry
 * - usable (active / grace) or read-only (expired): the application, with a banner for grace / expired
 * - anything else: the sign-in / activation screen with the message for that state
 */
import { useState, type ReactNode } from 'react';
import { ActivationScreen } from './ActivationScreen';
import { useLicense } from './LicenseContext';
import { LINKS, errorMessage, stateMessage } from './messages';

export function LicenseGate({ children }: { children: ReactNode }) {
  const { status, engineError, loading } = useLicense();

  if (loading && !status) {
    return (
      <div className="activation" data-testid="license-checking">
        <span className="bt-spinner-wrap" role="status" aria-label="กำลังตรวจสอบสิทธิ์ใช้งาน">
          <span className="bt-spinner" />
        </span>
        <p className="bt-caption">กำลังตรวจสอบสิทธิ์ใช้งาน…</p>
      </div>
    );
  }
  if (!status) return <EngineProblem message={engineError ? errorMessage(engineError) : null} />;
  if (status.configured && (status.usable || status.read_only)) return <>{children}</>;
  return <ActivationScreen />;
}

function EngineProblem({ message }: { message: string | null }) {
  const { refresh } = useLicense();
  const [busy, setBusy] = useState(false);
  return (
    <div className="activation" data-testid="engine-problem">
      <section className="activation__card bt-card bt-card--raised" aria-labelledby="engine-title">
        <h1 id="engine-title" className="bt-h2">
          ตรวจสอบสิทธิ์ใช้งานไม่ได้
        </h1>
        <p className="activation__body">
          {message ?? 'AI Engine ไม่ตอบสนอง'} สิทธิ์ใช้งานบนเครื่องไม่ได้หายไป ลองอีกครั้ง หรือปิดแล้วเปิดโปรแกรมใหม่
        </p>
        <button
          type="button"
          className="bt-btn bt-btn--primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void refresh().finally(() => {
              setBusy(false);
            });
          }}
        >
          {busy ? 'กำลังลองใหม่…' : 'ลองอีกครั้ง'}
        </button>
      </section>
    </div>
  );
}

/** Banner above the content when the licence needs attention but the app stays open. */
export function LicenseBanner() {
  const { status, refresh } = useLicense();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!status || (status.state !== 'grace' && status.state !== 'expired')) return null;
  const msg = stateMessage(status);
  const tone = status.state === 'expired' ? 'bt-alert--danger' : 'bt-alert--warning';
  return (
    <div className={`bt-alert ${tone} license-banner`} role="status" data-testid="license-banner">
      <span aria-hidden="true">!</span>
      <div className="license-banner__text">
        <div className="bt-alert__title">{msg.title}</div>
        {msg.body}
        {note && <div className="bt-caption">{note}</div>}
      </div>
      <div className="license-banner__actions">
        <button
          type="button"
          className="bt-btn bt-btn--secondary bt-btn--sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setNote(null);
            void refresh()
              .then((e) => {
                if (e) setNote(errorMessage(e));
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          {busy ? 'กำลังตรวจสอบ…' : 'ตรวจสอบอีกครั้ง'}
        </button>
        {status.state === 'expired' && (
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => void window.forge?.shell.openExternal(LINKS.contactSales)}
          >
            ต่ออายุ / ติดต่อฝ่ายขาย
          </button>
        )}
      </div>
    </div>
  );
}
