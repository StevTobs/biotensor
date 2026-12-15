/**
 * BT-04.01.15 Application Settings: kept by the main process in <userData>/settings.json.
 * The page can change only the listed fields, with the listed values. The default Projects folder is set
 * only through a system folder dialog (the page never sends a path).
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { AppSettings, AppSettingsPatch } from '../../shared/ipc';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  language: 'th',
  desktopNotifications: true,
  projectsFolder: null,
};

const THEMES = new Set(['dark', 'light', 'system']);
const LANGUAGES = new Set(['th', 'en']);
const MAX_PATH = 260;

/** Settings read from disk: anything unknown or damaged falls back to the default, field by field. */
export function normalizeSettings(raw: unknown): AppSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const folder = r['projectsFolder'];
  return {
    theme: THEMES.has(r['theme'] as string) ? (r['theme'] as AppSettings['theme']) : DEFAULT_SETTINGS.theme,
    language: LANGUAGES.has(r['language'] as string)
      ? (r['language'] as AppSettings['language'])
      : DEFAULT_SETTINGS.language,
    desktopNotifications:
      typeof r['desktopNotifications'] === 'boolean'
        ? r['desktopNotifications']
        : DEFAULT_SETTINGS.desktopNotifications,
    projectsFolder:
      typeof folder === 'string' && folder.length <= MAX_PATH && path.isAbsolute(folder) ? folder : null,
  };
}

/** A change sent by the page: only theme, language and desktop notifications, or a reset of the folder. */
export function sanitizeSettingsPatch(raw: unknown): AppSettingsPatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: AppSettingsPatch = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === 'theme' && THEMES.has(v as string)) out.theme = v as AppSettings['theme'];
    else if (k === 'language' && LANGUAGES.has(v as string)) out.language = v as AppSettings['language'];
    else if (k === 'desktopNotifications' && typeof v === 'boolean') out.desktopNotifications = v;
    else if (k === 'resetProjectsFolder' && v === true) out.resetProjectsFolder = true;
    else return null;
  }
  return Object.keys(out).length ? out : null;
}

export class SettingsStore {
  private current: AppSettings = { ...DEFAULT_SETTINGS };

  constructor(private readonly file: string) {}

  async load(): Promise<AppSettings> {
    try {
      this.current = normalizeSettings(JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown);
    } catch {
      this.current = { ...DEFAULT_SETTINGS }; // missing or damaged: defaults (the file is rewritten on change)
    }
    return this.get();
  }

  get(): AppSettings {
    return { ...this.current };
  }

  async update(patch: AppSettingsPatch & { projectsFolder?: string }): Promise<AppSettings> {
    const { resetProjectsFolder, ...rest } = patch;
    const next = normalizeSettings({ ...this.current, ...rest });
    if (resetProjectsFolder) next.projectsFolder = null;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
    await fs.rename(tmp, this.file);
    this.current = next;
    return this.get();
  }
}
