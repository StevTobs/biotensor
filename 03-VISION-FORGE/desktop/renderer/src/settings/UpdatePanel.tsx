import { useCallback, useEffect, useState } from 'react';
import type { ReleaseView, UpdateStatus } from '../../../shared/ipc';
import { useLang, useT } from '../i18n';

const POLL_MS = 1000;

const ERRORS: Record<string, [string, string]> = {
  'BT-UPD-0101': ['รุ่นนี้ยังไม่ได้ตั้งค่าการอัปเดตอัตโนมัติ', 'Automatic updates are not set up in this build'],
  'BT-UPD-0102': [
    'เชื่อมต่อแหล่งอัปเดตไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง',
    'Cannot reach the update source. Check the internet connection and try again.',
  ],
  'BT-UPD-0103': [
    'ข้อมูลรุ่นใหม่ไม่ถูกต้อง ไม่ได้ติดตั้งอะไร',
    'The update information is not valid. Nothing was installed.',
  ],
  'BT-UPD-0104': [
    'ลายเซ็นของข้อมูลอัปเดตไม่ถูกต้อง ไม่ได้ติดตั้งอะไรเพื่อความปลอดภัย',
    'The update is not signed by BIOTENSOR. Nothing was installed, for your safety.',
  ],
  'BT-UPD-0105': ['ดาวน์โหลดไม่สำเร็จ ลองอีกครั้ง', 'The download failed. Try again.'],
  'BT-UPD-0106': [
    'ไฟล์ที่ดาวน์โหลดไม่ตรงกับที่ BIOTENSOR ลงลายเซ็นไว้ จึงถูกลบทิ้ง',
    'The downloaded file does not match what BIOTENSOR signed, so it was deleted.',
  ],
  'BT-UPD-0107': ['พื้นที่ดิสก์ไม่พอสำหรับดาวน์โหลดรุ่นใหม่', 'Not enough disk space to download the update.'],
  'BT-UPD-0108': [
    'ติดตั้งรุ่นใหม่ไม่สำเร็จ ยังใช้รุ่นเดิมได้ตามปกติ',
    'The new version was not installed. The current version still works.',
  ],
  'BT-UPD-0110': ['ไม่มีรุ่นให้ติดตั้ง', 'There is no version to install.'],
};

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** BT-06.03.10–12: check for updates, download in the background, restart into it, or roll back. */
export function UpdatePanel() {
  const bridge = window.forge?.update;
  const tr = useT();
  const lang = useLang();
  const [s, setS] = useState<UpdateStatus | null>(null);

  const run = useCallback(async (work: Promise<UpdateStatus>) => {
    try {
      setS(await work);
    } catch {
      /* the main process refused: keep what is shown */
    }
  }, []);

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    bridge
      .status()
      .then((value) => {
        if (!cancelled) setS(value);
      })
      .catch(() => {
        /* nothing to show */
      });
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const busy = s?.phase === 'checking' || s?.phase === 'downloading';
  useEffect(() => {
    if (!bridge || !busy) return;
    const id = setInterval(() => void run(bridge.status()), POLL_MS);
    return () => {
      clearInterval(id);
    };
  }, [bridge, busy, run]);

  if (!bridge || !s) return null;

  const notes = (r: ReleaseView) => (lang === 'en' ? r.notes.en : r.notes.th);
  const install = () => {
    const msg = tr(
      'โปรแกรมจะปิดเพื่อติดตั้งแล้วเปิดใหม่เอง งานที่กำลังทำ (เช่น Training) จะหยุด บันทึกงานก่อน ดำเนินการต่อ?',
      'The app will close, install and reopen. Running work (such as training) will stop. Save first. Continue?',
    );
    if (window.confirm(msg)) void run(bridge.install());
  };
  const err = s.error ? (ERRORS[s.error.code] ?? [s.error.message, s.error.message]) : null;

  return (
    <section className="app-settings bt-card" aria-labelledby="update-title" data-testid="update-panel">
      <h2 id="update-title" className="bt-h3">
        {tr('อัปเดตโปรแกรม', 'Updates')}
      </h2>
      <p data-testid="update-current">
        {tr('รุ่นที่ใช้อยู่', 'Installed version')}: <strong className="bt-num">v{s.current}</strong>
        {s.lastChecked && (
          <span className="bt-caption">
            {' · '}
            {tr('ตรวจล่าสุด', 'Last checked')}{' '}
            {new Date(s.lastChecked).toLocaleString(lang === 'en' ? 'en-GB' : 'th-TH')}
          </span>
        )}
      </p>

      {s.lastInstall && (
        <p
          className={`bt-alert ${s.lastInstall.ok ? 'bt-alert--success' : 'bt-alert--danger'}`}
          role="status"
          data-testid="update-last-install"
        >
          {s.lastInstall.ok
            ? s.lastInstall.kind === 'rollback'
              ? tr(`ย้อนกลับเป็น v${s.lastInstall.to} แล้ว`, `Rolled back to v${s.lastInstall.to}`)
              : tr(`อัปเดตเป็น v${s.lastInstall.to} แล้ว`, `Updated to v${s.lastInstall.to}`)
            : tr(
                `ติดตั้ง v${s.lastInstall.to} ไม่สำเร็จ ยังใช้ v${s.current} ได้ตามปกติ`,
                `v${s.lastInstall.to} was not installed; v${s.current} still works`,
              )}
        </p>
      )}

      {!s.configured ? (
        <p className="bt-caption" data-testid="update-not-configured">
          {tr(
            'รุ่นนี้ยังไม่ได้ตั้งค่าการอัปเดตอัตโนมัติ ดาวน์โหลดรุ่นใหม่ได้จากเว็บไซต์ BIOTENSOR',
            'Automatic updates are not set up in this build. Download new versions from the BIOTENSOR website.',
          )}
        </p>
      ) : (
        <>
          {s.latest ? (
            <div data-testid="update-available">
              <p>
                <strong>
                  {tr(`มีรุ่นใหม่ v${s.latest.version}`, `Version ${s.latest.version} is available`)}
                </strong>{' '}
                <span className="bt-caption bt-num">({mb(s.latest.size)})</span>
              </p>
              {notes(s.latest) && <p className="bt-caption">{notes(s.latest)}</p>}
            </div>
          ) : (
            s.phase === 'up-to-date' && (
              <p data-testid="update-up-to-date">{tr('ใช้รุ่นล่าสุดอยู่แล้ว', 'You have the latest version')}</p>
            )
          )}

          {s.phase === 'downloading' && s.progress && (
            <div data-testid="update-progress">
              <progress max={s.progress.total} value={s.progress.done} />
              <span className="bt-caption bt-num">
                {' '}
                {mb(s.progress.done)} / {mb(s.progress.total)}
              </span>
            </div>
          )}

          <div className="app-settings__row">
            <button
              type="button"
              className="bt-btn bt-btn--secondary bt-btn--sm"
              data-testid="update-check"
              disabled={busy || s.phase === 'installing'}
              onClick={() => void run(bridge.check())}
            >
              {s.phase === 'checking' ? tr('กำลังตรวจ…', 'Checking…') : tr('ตรวจหารุ่นใหม่', 'Check for updates')}
            </button>
            {s.latest && s.phase !== 'ready' && s.phase !== 'downloading' && (
              <button
                type="button"
                className="bt-btn bt-btn--secondary bt-btn--sm"
                data-testid="update-download"
                onClick={() => void run(bridge.download('update'))}
              >
                {tr('ดาวน์โหลด', 'Download')}
              </button>
            )}
            {s.phase === 'downloading' && (
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                data-testid="update-cancel"
                onClick={() => void run(bridge.cancel())}
              >
                {tr('ยกเลิก', 'Cancel')}
              </button>
            )}
            {s.phase === 'ready' && (
              <button
                type="button"
                className="bt-btn bt-btn--primary bt-btn--sm"
                data-testid="update-install"
                onClick={install}
              >
                {s.target === 'rollback'
                  ? tr(
                      `รีสตาร์ทเพื่อย้อนกลับเป็น v${s.rollback?.version ?? ''}`,
                      `Restart to roll back to v${s.rollback?.version ?? ''}`,
                    )
                  : tr(
                      `รีสตาร์ทเพื่อติดตั้ง v${s.latest?.version ?? ''}`,
                      `Restart to install v${s.latest?.version ?? ''}`,
                    )}
              </button>
            )}
          </div>

          {s.rollback && s.phase !== 'downloading' && !(s.phase === 'ready' && s.target === 'rollback') && (
            <p className="bt-caption" data-testid="update-rollback">
              {tr(
                `มีปัญหากับรุ่นนี้? ย้อนกลับเป็น v${s.rollback.version} ได้ (Project สิทธิ์ใช้งาน และการตั้งค่ายังอยู่)`,
                `Problems with this version? You can go back to v${s.rollback.version} (projects, licence and settings stay).`,
              )}{' '}
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                data-testid="update-rollback-download"
                onClick={() => void run(bridge.download('rollback'))}
              >
                {tr(`ดาวน์โหลด v${s.rollback.version}`, `Download v${s.rollback.version}`)}
              </button>
            </p>
          )}
        </>
      )}

      {err && s.error?.code !== 'BT-UPD-0101' && (
        <p className="bt-alert bt-alert--danger" role="alert" data-testid="update-error">
          {tr(err[0], err[1])} <span className="bt-num">({s.error?.code})</span>
        </p>
      )}
      <p className="bt-caption">
        {tr(
          'ตรวจลายเซ็นดิจิทัลของ BIOTENSOR ก่อนติดตั้งทุกครั้ง · ส่งเฉพาะหมายเลขรุ่น ไม่ส่งข้อมูล Project หรือรูปภาพ',
          'Every update is checked against the BIOTENSOR digital signature · only the version number is sent, never projects or pictures',
        )}
      </p>
    </section>
  );
}
