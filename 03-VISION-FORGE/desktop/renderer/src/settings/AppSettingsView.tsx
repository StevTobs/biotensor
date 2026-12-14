import { useEffect, useState } from 'react';
import type { AppInfo, AppSettings } from '../../../shared/ipc';
import { useT } from '../i18n';
import { changeSettings, chooseProjectsFolder, loadSettings, useAppSettings } from './appSettings';

const THEMES: { id: AppSettings['theme']; th: string; en: string }[] = [
  { id: 'dark', th: 'มืด', en: 'Dark' },
  { id: 'light', th: 'สว่าง', en: 'Light' },
  { id: 'system', th: 'ตามระบบ Windows', en: 'Use Windows setting' },
];
const LANGUAGES: { id: AppSettings['language']; label: string }[] = [
  { id: 'th', label: 'ภาษาไทย' },
  { id: 'en', label: 'English' },
];

/** BT-04.01.15 Application Settings page (below the licence panel on the Settings route). */
export function AppSettingsView({ info }: { info: AppInfo | null }) {
  const view = useAppSettings();
  const tr = useT();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!view) void loadSettings();
  }, [view]);
  if (!view) return null;
  const s = view.settings;
  const save = async (ok: Promise<boolean>) => {
    setError(!(await ok));
  };
  return (
    <section className="app-settings bt-card" aria-labelledby="app-settings-title" data-testid="app-settings">
      <h2 id="app-settings-title" className="bt-h3">
        {tr('การตั้งค่าโปรแกรม', 'Application Settings')}
      </h2>
      <fieldset className="app-settings__group">
        <legend>{tr('ธีม', 'Theme')}</legend>
        {THEMES.map((t) => (
          <label key={t.id} className="app-settings__choice">
            <input
              type="radio"
              name="theme"
              value={t.id}
              checked={s.theme === t.id}
              data-testid={`settings-theme-${t.id}`}
              onChange={() => void save(changeSettings({ theme: t.id }))}
            />
            {tr(t.th, t.en)}
          </label>
        ))}
      </fieldset>
      <fieldset className="app-settings__group">
        <legend>{tr('ภาษา / Language', 'Language')}</legend>
        {LANGUAGES.map((l) => (
          <label key={l.id} className="app-settings__choice">
            <input
              type="radio"
              name="language"
              value={l.id}
              checked={s.language === l.id}
              data-testid={`settings-language-${l.id}`}
              onChange={() => void save(changeSettings({ language: l.id }))}
            />
            {l.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="app-settings__group">
        <legend>{tr('โฟลเดอร์เริ่มต้นสำหรับ Project ใหม่', 'Default folder for new Projects')}</legend>
        <p className="app-settings__path bt-num" data-testid="settings-projects-folder">
          {view.projectsFolder}
        </p>
        <div className="app-settings__row">
          <button
            type="button"
            className="bt-btn bt-btn--secondary bt-btn--sm"
            data-testid="settings-projects-change"
            onClick={() => void chooseProjectsFolder()}
          >
            {tr('เปลี่ยนโฟลเดอร์…', 'Change folder…')}
          </button>
          {s.projectsFolder && (
            <button
              type="button"
              className="bt-btn bt-btn--ghost bt-btn--sm"
              data-testid="settings-projects-reset"
              onClick={() => void save(changeSettings({ resetProjectsFolder: true }))}
            >
              {tr('ใช้ค่าเริ่มต้น (Documents)', 'Use default (Documents)')}
            </button>
          )}
        </div>
      </fieldset>
      <fieldset className="app-settings__group">
        <legend>{tr('การแจ้งเตือน', 'Notifications')}</legend>
        <label className="app-settings__choice">
          <input
            type="checkbox"
            checked={s.desktopNotifications}
            data-testid="settings-desktop-notifications"
            onChange={(e) => void save(changeSettings({ desktopNotifications: e.target.checked }))}
          />
          {tr(
            'แสดงการแจ้งเตือนของ Windows เมื่องานเสร็จขณะที่โปรแกรมไม่ได้อยู่ด้านหน้า',
            'Show a Windows notification when a job finishes while the app is in the background',
          )}
        </label>
      </fieldset>
      {error && (
        <p className="bt-alert bt-alert--danger" role="alert" data-testid="settings-error">
          {tr('บันทึกการตั้งค่าไม่สำเร็จ ลองอีกครั้ง', 'Could not save the settings. Try again.')}
        </p>
      )}
      <p className="bt-caption">
        {tr('การตั้งค่าเก็บในเครื่องนี้เท่านั้น', 'Settings are stored on this computer only')}
        {info ? ` · Vision Forge v${info.version}` : ''}
      </p>
    </section>
  );
}
