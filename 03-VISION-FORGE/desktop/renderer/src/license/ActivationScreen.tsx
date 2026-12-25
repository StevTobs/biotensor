/**
 * Sign in and activation (BT-04.01.02). Shown when the licence is not usable and not read-only:
 * not activated, invalid, revoked, clock suspect, device changed, or a build without a pinned key.
 * The password goes only to the engine host (and from there to the License Server over HTTPS); it is not
 * stored anywhere and the field is cleared after each attempt.
 */
import { useId, useState, type SyntheticEvent } from 'react';
import type { ForgeError, LicenseSummary } from '../../../shared/ipc';
import markUrl from '../../../../../07-SHARED/brand-assets/logo/biotensor-mark-dark.svg';
import { t, useT } from '../i18n';
import { useLicense } from './LicenseContext';
import {
  LINKS,
  editionLabel,
  errorMessage,
  formatDate,
  stateMessage,
  statusLabel,
  termLabel,
} from './messages';

type Step = 'sign-in' | 'choose';

function openLink(url: string): void {
  void window.forge?.shell.openExternal(url);
}

export function ActivationScreen() {
  const { status, refresh, apply } = useLicense();
  const [step, setStep] = useState<Step>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [licenses, setLicenses] = useState<LicenseSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const emailId = useId();
  const passwordId = useId();
  const tr = useT();

  if (!status) return null;
  const msg = stateMessage(status);
  const needsServerCheck = status.state === 'clock_suspect' || status.state === 'device_changed';
  const canSignIn = status.configured && !needsServerCheck;

  function fail(e: ForgeError): void {
    setError(errorMessage(e));
    if (e.code === 'BT-LIC-1401') setStep('sign-in');
  }

  async function onSignIn(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const bridge = window.forge;
    if (!bridge || busy) return;
    setBusy('sign-in');
    setError(null);
    try {
      const r = await bridge.license.signIn(email.trim(), password);
      if (!r.ok) {
        fail(r.error);
        return;
      }
      setLicenses(r.value.licenses);
      const firstUsable = r.value.licenses.find((l) => isActivatable(l));
      setSelected(firstUsable?.license_id ?? null);
      setStep('choose');
    } finally {
      setPassword('');
      setBusy(null);
    }
  }

  async function onActivate(): Promise<void> {
    const bridge = window.forge;
    if (!bridge || !selected || busy) return;
    setBusy('activate');
    setError(null);
    try {
      const r = await bridge.license.activate(selected);
      if (r.ok) apply(r.value);
      else fail(r.error);
    } finally {
      setBusy(null);
    }
  }

  async function onTrial(): Promise<void> {
    const bridge = window.forge;
    if (!bridge || busy) return;
    setBusy('trial');
    setError(null);
    try {
      const r = await bridge.license.startTrial();
      if (r.ok) apply(r.value);
      else fail(r.error);
    } finally {
      setBusy(null);
    }
  }

  async function onSignOut(): Promise<void> {
    await window.forge?.license.signOut();
    setStep('sign-in');
    setLicenses([]);
    setSelected(null);
    setError(null);
  }

  async function onRetry(): Promise<void> {
    if (busy) return;
    setBusy('retry');
    setError(null);
    try {
      const e = await refresh();
      if (e) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="activation" data-testid="activation-screen" data-state={status.state}>
      <section className="activation__card bt-card bt-card--raised" aria-labelledby="activation-title">
        <img className="activation__mark" src={markUrl} alt="" width={48} height={48} />
        <p className="bt-overline">BIOTENSOR Vision Forge</p>
        <h1 id="activation-title" className="bt-h2">
          {msg.title}
        </h1>
        <p className="activation__body" data-testid="activation-message">
          {msg.body}
        </p>

        {error && (
          <div className="bt-alert bt-alert--danger" role="alert" data-testid="activation-error">
            <span aria-hidden="true">!</span>
            <div>{error}</div>
          </div>
        )}

        {needsServerCheck && (
          <button
            type="button"
            className="bt-btn bt-btn--primary"
            onClick={() => void onRetry()}
            disabled={busy !== null}
          >
            {busy === 'retry' ? tr('กำลังตรวจสอบ…', 'Checking…') : tr('ตรวจสอบอีกครั้ง', 'Check again')}
          </button>
        )}

        {canSignIn && step === 'sign-in' && (
          <form className="activation__form" onSubmit={(e) => void onSignIn(e)} noValidate>
            <div className="bt-field">
              <label className="bt-label" htmlFor={emailId}>
                {tr('อีเมล', 'Email')}
              </label>
              <input
                id={emailId}
                className="bt-input"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
                required
                maxLength={254}
              />
            </div>
            <div className="bt-field">
              <label className="bt-label" htmlFor={passwordId}>
                {tr('รหัสผ่าน', 'Password')}
              </label>
              <input
                id={passwordId}
                className="bt-input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
                required
                maxLength={1024}
              />
            </div>
            <button
              type="submit"
              className="bt-btn bt-btn--primary"
              disabled={busy !== null || !email.trim() || !password}
            >
              {busy === 'sign-in' ? tr('กำลังเข้าสู่ระบบ…', 'Signing in…') : tr('เข้าสู่ระบบ', 'Sign in')}
            </button>
            <div className="activation__links">
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                onClick={() => {
                  openLink(LINKS.register);
                }}
              >
                {tr('สมัครบัญชี', 'Create account')}
              </button>
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                onClick={() => {
                  openLink(LINKS.forgot);
                }}
              >
                {tr('ลืมรหัสผ่าน', 'Forgot password')}
              </button>
            </div>
          </form>
        )}

        {canSignIn && step === 'choose' && (
          <div className="activation__choose">
            {licenses.length > 0 ? (
              <fieldset className="activation__licenses">
                <legend className="bt-label">
                  {tr('เลือก License ที่จะเปิดใช้งานบนเครื่องนี้', 'Choose a License to activate on this computer')}
                </legend>
                {licenses.map((l) => (
                  <label key={l.license_id} className="activation__license" data-disabled={!isActivatable(l)}>
                    <input
                      type="radio"
                      name="license"
                      value={l.license_id}
                      checked={selected === l.license_id}
                      disabled={!isActivatable(l)}
                      onChange={() => {
                        setSelected(l.license_id);
                      }}
                    />
                    <span className="activation__license-main">
                      <strong>
                        Vision Forge {editionLabel(l.edition)} · {termLabel(l.term)}
                      </strong>
                      <span className="bt-caption">{licenseDetails(l)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="bt-caption" data-testid="no-licenses">
                {tr('บัญชีนี้ยังไม่มี License ของ Vision Forge', 'This account has no Vision Forge License yet')}
              </p>
            )}
            <div className="activation__actions">
              {licenses.length > 0 && (
                <button
                  type="button"
                  className="bt-btn bt-btn--primary"
                  onClick={() => void onActivate()}
                  disabled={busy !== null || !selected}
                >
                  {busy === 'activate'
                    ? tr('กำลังเปิดใช้งาน…', 'Activating…')
                    : tr('เปิดใช้งานบนเครื่องนี้', 'Activate on this computer')}
                </button>
              )}
              <button
                type="button"
                className={licenses.length > 0 ? 'bt-btn bt-btn--secondary' : 'bt-btn bt-btn--primary'}
                onClick={() => void onTrial()}
                disabled={busy !== null}
              >
                {busy === 'trial'
                  ? tr('กำลังเริ่มทดลองใช้…', 'Starting trial…')
                  : tr('เริ่มทดลองใช้ Vision Forge Lite', 'Start Vision Forge Lite trial')}
              </button>
            </div>
            <p className="bt-caption">
              {tr(
                'ระยะทดลองกำหนดโดย License Server และเริ่มนับตั้งแต่เปิดใช้งานครั้งแรก วันหมดอายุจริงจะแสดงที่หน้าหลักหลังเปิดใช้งาน ใช้ได้ 1 ครั้งต่อองค์กร',
                'The trial length is set by the License Server and starts at first activation. The actual expiry date is shown on Home after activation. One trial per organization.',
              )}
            </p>
            <div className="activation__links">
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                onClick={() => {
                  openLink(LINKS.contactSales);
                }}
              >
                {tr('ติดต่อฝ่ายขาย', 'Contact Sales')}
              </button>
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                onClick={() => void onSignOut()}
              >
                {tr('ออกจากระบบ', 'Sign out')}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function licenseDetails(l: LicenseSummary): string {
  return [
    l.organization,
    statusLabel(l.status),
    t(
      `ใช้แล้ว ${String(l.seats_used)}/${String(l.seats)} เครื่อง`,
      `${String(l.seats_used)}/${String(l.seats)} computers used`,
    ),
    l.expires_at ? t(`หมดอายุ ${formatDate(l.expires_at)}`, `Expires ${formatDate(l.expires_at)}`) : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
}

function isActivatable(l: LicenseSummary): boolean {
  return l.status === 'active' || l.status === 'not_started';
}
