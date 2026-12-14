/**
 * BT-04.01.15: the renderer's copy of the application settings. The main process owns them; this keeps the
 * latest answer, applies the theme to the page and tells the notification module whether to use system
 * notifications.
 */
import { useSyncExternalStore } from 'react';
import type { AppSettings, AppSettingsPatch, SettingsView } from '../../../shared/ipc';
import { setLanguage } from '../i18n';
import { setDesktopNotices } from '../notify/notifications';

let view: SettingsView | null = null;
const listeners = new Set<() => void>();

function apply(next: SettingsView): void {
  view = next;
  applyTheme(next.settings.theme);
  setDesktopNotices(next.settings.desktopNotifications);
  setLanguage(next.settings.language);
  for (const l of listeners) l();
}

export function applyTheme(theme: AppSettings['theme']): void {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

export async function loadSettings(): Promise<SettingsView | null> {
  const app = window.forge?.app;
  if (!app) return null;
  const next = await app.getSettings();
  apply(next);
  return next;
}

/** Saves a change; false when the main process refused or could not save it. */
export async function changeSettings(patch: AppSettingsPatch): Promise<boolean> {
  const next = await window.forge?.app.setSettings(patch);
  if (!next) return false;
  apply(next);
  return true;
}

/** Opens the system folder dialog; false when cancelled. */
export async function chooseProjectsFolder(): Promise<boolean> {
  const next = await window.forge?.app.chooseProjectsFolder();
  if (!next) return false;
  apply(next);
  return true;
}

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export function useAppSettings(): SettingsView | null {
  return useSyncExternalStore(subscribe, () => view);
}

/** For tests. */
export function resetAppSettings(): void {
  view = null;
  for (const l of listeners) l();
}
