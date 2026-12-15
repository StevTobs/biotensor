/**
 * Decides what the user sees from the licence state (BT-04.01.02):
 * - checking: a short "checking licence" screen
 * - engine not answering and no status yet: the engine problem screen with a retry
 * - usable (active / grace) or read-only (expired): the application, with a banner for grace / expired
 * - anything else: the sign-in / activation screen with the message for that state
 */
import { useState, type ReactNode } from 'react';
import { ActivationScreen } from './ActivationScreen';
import { useT } from '../i18n';
import { useLicense } from './LicenseContext';
import { LINKS, errorMessage, stateMessage } from './messages';

export function LicenseGate({ children }: { children: ReactNode }) {
  const { status, engineError, loading } = useLicense();
  const tr = useT();

  if (loading && !status) {
    return (
      <div className="activation" data-testid="license-checking">
        <span
          className="bt-spinner-wrap"
          role="status"
          aria-label={tr('กำลังตรวจสอบสิทธิ์ใช้งาน', 'Checking License')}
        >
          <span className="bt-spinner" />
        </span>
        <p className="bt-caption">{tr('กำลังตรวจสอบสิทธิ์ใช้งาน…', 'Checking License…')}</p>
      </div>
    );
  }
  if (!status) return <EngineProblem message={engineError ? errorMessage(engineError) : null} />;
  if (status.configured && (status.usable || status.read_only)) return <>{children}</>;
  return <ActivationScreen />;
}

function EngineProblem({ message }: { message: string | null }) {
  const { refresh } = useLicense();
  const tr = useT();
  const [busy, setBusy] = useState(false);
  return (
    <div className="activation" data-testid="engine-problem">
      <section className="activation__card bt-card bt-card--raised" aria-labelledby="engine-title">
        <h1 id="engine-title" className="bt-h2">
          {tr('ตรวจสอบสิทธิ์ใช้งานไม่ได้', 'Cannot check License')}
        </h1>
        <p className="activation__body">
          {message ?? tr('AI Engine ไม่ตอบสนอง', 'The AI Engine is not responding.')}{' '}
          {tr(
            'สิทธิ์ใช้งานบนเครื่องไม่ได้หายไป ลองอีกครั้ง หรือปิดแล้วเปิดโปรแกรมใหม่',
            'The License on this computer is not lost. Try again, or close and reopen the app.',
          )}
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
          {busy ? tr('กำลังลองใหม่…', 'Retrying…') : tr('ลองอีกครั้ง', 'Try again')}
        </button>
      </section>
    </div>
  );
}

/** Banner above the content when the licence needs attention but the app stays open. */
export function LicenseBanner() {
  const { status, refresh } = useLicense();
  const tr = useT();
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
          {busy ? tr('กำลังตรวจสอบ…', 'Checking…') : tr('ตรวจสอบอีกครั้ง', 'Check again')}
        </button>
        {status.state === 'expired' && (
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => void window.forge?.shell.openExternal(LINKS.contactSales)}
          >
            {tr('ต่ออายุ / ติดต่อฝ่ายขาย', 'Renew / Contact Sales')}
          </button>
        )}
      </div>
    </div>
  );
}
