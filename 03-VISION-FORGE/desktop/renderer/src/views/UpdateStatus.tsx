import { useEffect, useState } from 'react';
import type { ForgeError, ForgeResult, UpdateCheck } from '../../../shared/ipc';
import { useT } from '../i18n';

/**
 * BT-06.03.10 Auto Update / BT-06.03.11 Update Signature Verification, on the Home page.
 * Checks once when Home opens. The engine host only passes on an offer whose Ed25519 signature, expiry and
 * version it verified; the installer the user downloads is checked against the offer's SHA-256 before it runs.
 * Only the app version is sent; nothing from projects.
 */
export function UpdateStatus() {
  const tr = useT();
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [busy, setBusy] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

  const apply = (res: ForgeResult<UpdateCheck>) => {
    if (res.ok) {
      setCheck(res.value);
      setError(null);
    } else setError(res.error);
  };

  useEffect(() => {
    let stale = false;
    void window.forge?.license.checkUpdate().then((res) => {
      if (!stale) apply(res);
    });
    return () => {
      stale = true;
    };
  }, []);

  const retry = async () => {
    const bridge = window.forge?.license;
    if (!bridge) return;
    setBusy(true);
    apply(await bridge.checkUpdate());
    setBusy(false);
  };

  const install = async () => {
    setInstallError(null);
    const res = await window.forge?.license.installDownloadedUpdate();
    if (!res || res.ok || res.error.code === 'BT-ENG-1008') return;
    setInstallError(
      res.error.code === 'BT-ENG-1007'
        ? tr(
            'ไฟล์ที่เลือกไม่ตรงกับไฟล์ติดตั้งที่ BIOTENSOR ลงลายเซ็นไว้ (ขนาดหรือ checksum ไม่ตรง) ไม่ได้ติดตั้ง ดาวน์โหลดใหม่จากหน้าเว็บ',
            'The chosen file does not match the installer BIOTENSOR signed (size or checksum differs). Nothing was installed. Download it again from the website.',
          )
        : tr('เริ่มติดตั้งไม่ได้ ลองอีกครั้ง', 'Could not start the installer. Try again.'),
    );
  };

  if (!check && !error)
    return <span data-testid="update-status">{tr('กำลังตรวจอัปเดต…', 'Checking for updates…')}</span>;
  if (error) {
    const text =
      error.code === 'BT-ENG-1005'
        ? tr(
            'ข้อมูลอัปเดตที่ได้รับไม่ผ่านการตรวจลายเซ็น จึงไม่แสดงและไม่ติดตั้ง',
            'The update information failed signature verification, so it is ignored.',
          )
        : error.code === 'BT-ENG-1002'
          ? tr('รุ่นนี้ไม่ได้ตั้งค่าการตรวจอัปเดต', 'This build is not set up to check for updates')
          : tr(
              'ตรวจอัปเดตไม่ได้ตอนนี้ (ออฟไลน์หรือเซิร์ฟเวอร์ไม่ตอบ)',
              'Cannot check for updates now (offline or server not responding)',
            );
    return (
      <span data-testid="update-status" data-state="error">
        {text}{' '}
        <button
          type="button"
          className="bt-btn bt-btn--ghost bt-btn--sm"
          onClick={() => void retry()}
          disabled={busy}
        >
          {tr('ลองอีกครั้ง', 'Try again')}
        </button>
      </span>
    );
  }
  if (!check) return <span data-testid="update-status">-</span>;
  const offer = check.latest;
  if (!check.update_available || !offer)
    return (
      <span data-testid="update-status" data-state="current">
        {tr('เป็นรุ่นล่าสุดแล้ว', 'Up to date')}
      </span>
    );
  return (
    <div data-testid="update-status" data-state="available">
      <div
        className={`bt-alert ${offer.mandatory ? 'bt-alert--warning' : 'bt-alert--success'}`}
        role="status"
        data-testid="update-available"
      >
        <span aria-hidden="true">{offer.mandatory ? '!' : '↑'}</span>
        <div>
          <strong>{tr(`มีรุ่นใหม่ v${offer.version}`, `New version v${offer.version} is available`)}</strong>
          {offer.mandatory && (
            <p data-testid="update-mandatory">
              {tr(
                'รุ่นที่ใช้อยู่ไม่ได้รับการสนับสนุนแล้ว ควรอัปเดตก่อนใช้งานต่อ ข้อมูล Project จะยังอยู่ครบ',
                'This version is no longer supported. Please update; your Projects are kept.',
              )}
            </p>
          )}
          {offer.release_notes && <p className="bt-caption">{offer.release_notes}</p>}
          <div className="home__actions">
            <button
              type="button"
              className="bt-btn bt-btn--secondary bt-btn--sm"
              data-testid="update-open-download"
              onClick={() => void window.forge?.shell.openExternal(offer.download_page)}
            >
              {tr('เปิดหน้าดาวน์โหลด', 'Open the download page')}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn--primary bt-btn--sm"
              data-testid="update-install"
              onClick={() => void install()}
            >
              {tr('ติดตั้งจากไฟล์ที่ดาวน์โหลดแล้ว', 'Install the downloaded file')}
            </button>
          </div>
          <p className="bt-caption">
            {tr(
              'ไฟล์ติดตั้งจะถูกตรวจ checksum กับข้อมูลที่ BIOTENSOR ลงลายเซ็นก่อนเริ่ม โปรแกรมจะปิดเพื่อติดตั้ง Project และการตั้งค่ายังอยู่',
              'The installer is checked against the checksum BIOTENSOR signed before it starts. The app closes to install; Projects and settings are kept.',
            )}
          </p>
          {installError && (
            <p role="alert" className="bt-caption" data-testid="update-install-error">
              {installError}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
