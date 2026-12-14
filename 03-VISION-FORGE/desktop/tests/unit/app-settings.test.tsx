import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SettingsStore,
  normalizeSettings,
  sanitizeSettingsPatch,
} from '../../electron/main/app-settings';
import { AppSettingsView } from '../../renderer/src/settings/AppSettingsView';
import { resetAppSettings } from '../../renderer/src/settings/appSettings';
import { DEFAULT_PROJECTS, appInfo, installBridge, removeBridge, resetSettings } from '../helpers/bridge';

describe('BT-04.01.15 settings in the main process', () => {
  it('accepts only known fields and values from the page (never a path)', () => {
    expect(sanitizeSettingsPatch({ theme: 'light' })).toEqual({ theme: 'light' });
    expect(sanitizeSettingsPatch({ language: 'en', desktopNotifications: false })).toEqual({
      language: 'en',
      desktopNotifications: false,
    });
    expect(sanitizeSettingsPatch({ resetProjectsFolder: true })).toEqual({ resetProjectsFolder: true });
    for (const bad of [
      { theme: 'neon' },
      { projectsFolder: 'C:\\evil' },
      { language: 'fr' },
      { desktopNotifications: 'yes' },
      {},
      null,
      [],
    ])
      expect(sanitizeSettingsPatch(bad)).toBeNull();
  });

  it('a damaged or partial file falls back to defaults field by field', () => {
    expect(normalizeSettings('garbage')).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ theme: 'light', projectsFolder: 'relative/path', language: 9 })).toEqual({
      ...DEFAULT_SETTINGS,
      theme: 'light',
    });
  });

  it('saves to disk and reads back after a restart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bt-settings-'));
    const file = path.join(dir, 'settings.json');
    const a = new SettingsStore(file);
    expect(await a.load()).toEqual(DEFAULT_SETTINGS);
    const folder = path.join(dir, 'Projects');
    await a.update({ theme: 'system', projectsFolder: folder });
    const b = new SettingsStore(file);
    expect(await b.load()).toEqual({ ...DEFAULT_SETTINGS, theme: 'system', projectsFolder: folder });
    await b.update({ resetProjectsFolder: true });
    expect((JSON.parse(readFileSync(file, 'utf8')) as { projectsFolder: unknown }).projectsFolder).toBeNull();
    writeFileSync(file, '{ broken');
    expect(await new SettingsStore(file).load()).toEqual(DEFAULT_SETTINGS);
  });
});

describe('BT-04.01.15 settings page', () => {
  beforeEach(() => {
    resetSettings();
    resetAppSettings();
    installBridge();
  });
  afterEach(() => {
    removeBridge();
    document.documentElement.setAttribute('data-theme', 'dark');
  });

  it('theme applies to the page at once and is saved', async () => {
    const bridge = installBridge();
    render(<AppSettingsView info={appInfo} />);
    await userEvent.click(await screen.findByTestId('settings-theme-light'));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(bridge.app.setSettings).toHaveBeenCalledWith({ theme: 'light' });
    await userEvent.click(screen.getByTestId('settings-theme-system'));
    await waitFor(() => expect(document.documentElement.hasAttribute('data-theme')).toBe(false));
  });

  it('projects folder: shows the default, changes through the dialog, resets', async () => {
    const bridge = installBridge();
    render(<AppSettingsView info={appInfo} />);
    expect(await screen.findByTestId('settings-projects-folder')).toHaveTextContent(DEFAULT_PROJECTS);
    expect(screen.queryByTestId('settings-projects-reset')).toBeNull();
    await userEvent.click(screen.getByTestId('settings-projects-change'));
    expect(bridge.app.chooseProjectsFolder).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('settings-projects-folder')).toHaveTextContent('D:\\Work\\Projects'),
    );
    await userEvent.click(screen.getByTestId('settings-projects-reset'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-projects-folder')).toHaveTextContent(DEFAULT_PROJECTS),
    );
  });

  it('notifications toggle and a refused save', async () => {
    const bridge = installBridge();
    render(<AppSettingsView info={appInfo} />);
    const box = await screen.findByTestId('settings-desktop-notifications');
    await userEvent.click(box);
    expect(bridge.app.setSettings).toHaveBeenCalledWith({ desktopNotifications: false });
    bridge.app.setSettings = async () => null;
    await userEvent.click(screen.getByTestId('settings-language-en'));
    expect(await screen.findByTestId('settings-error')).toBeInTheDocument();
  });
});
