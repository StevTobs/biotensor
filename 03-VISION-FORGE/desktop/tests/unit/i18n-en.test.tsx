import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LicenseStatus } from '../../shared/ipc';
import { setLanguage } from '../../renderer/src/i18n';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { AppSettingsView } from '../../renderer/src/settings/AppSettingsView';
import { resetAppSettings } from '../../renderer/src/settings/appSettings';
import { StatusBar } from '../../renderer/src/shell/StatusBar';
import { DatasetView } from '../../renderer/src/views/DatasetView';
import { HomeView } from '../../renderer/src/views/HomeView';
import {
  ACTIVE_LITE,
  appInfo,
  fakeWork,
  installBridge,
  licenseBridge,
  openProject,
  projectBridge,
  removeBridge,
  resetSettings,
  settingsState,
  workBridge,
} from '../helpers/bridge';

/** BT-04.01.17: with English selected, the main pages show no Thai text. */
const THAI = /[\u0E00-\u0E7F]/;

/** Text plus the attributes people (and screen readers) see. */
function visibleText(root: Element): string {
  const attrs = ['aria-label', 'title', 'placeholder', 'alt'];
  const parts = [root.textContent];
  for (const el of root.querySelectorAll('*')) for (const a of attrs) parts.push(el.getAttribute(a) ?? '');
  return parts.join(' ');
}

function ctx(s: LicenseStatus | null): LicenseContextValue {
  return { status: s, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

beforeEach(() => {
  resetSettings();
  resetAppSettings();
  setLanguage('en');
});

afterEach(() => {
  setLanguage('th');
  removeBridge();
});

describe('English UI (BT-04.01.17)', () => {
  it('Home page', () => {
    installBridge(licenseBridge(ACTIVE_LITE));
    const { container } = render(<HomeView license={ctx(ACTIVE_LITE)} info={appInfo} />);
    expect(screen.getByTestId('home-workflow-nodes').textContent).toMatch(/AI Node/);
    expect(visibleText(container)).not.toMatch(THAI);
  });

  it('status bar', () => {
    installBridge(licenseBridge(ACTIVE_LITE));
    const { container } = render(<StatusBar info={appInfo} license={ctx(ACTIVE_LITE)} />);
    expect(screen.getByTestId('status-engine')).toHaveTextContent('AI Engine: Connected');
    expect(screen.getByTestId('status-saved')).toHaveTextContent('Auto Save');
    expect(screen.getByTestId('status-license')).toHaveTextContent('License');
    expect(visibleText(container)).not.toMatch(THAI);
  });

  it('Dataset page with an open project', async () => {
    installBridge(
      licenseBridge(ACTIVE_LITE),
      undefined,
      projectBridge(),
      workBridge(
        fakeWork({
          classes: [{ id: 5, name: 'Good (sample)', color: '#39E6B0' }],
          images: [
            { id: 1, width: 64, height: 48, class_id: null },
            { id: 2, width: 64, height: 48, class_id: 5 },
          ],
        }),
      ),
    );
    const { container } = render(
      <DatasetView project={openProject({ task: 'classification', name: 'Shrimp HP (sample)' })} />,
    );
    await screen.findAllByTestId('dataset-tile');
    expect(container.textContent).toMatch(/Class/);
    expect(visibleText(container)).not.toMatch(THAI);
  });

  it('Application Settings (the "ภาษาไทย" choice stays in Thai)', async () => {
    // The page applies the saved language on load, so the saved settings say English too.
    settingsState.view.settings.language = 'en';
    installBridge();
    const { container } = render(<AppSettingsView info={appInfo} />);
    await screen.findByTestId('settings-projects-folder');
    expect(container).toHaveTextContent('Application Settings');
    expect(container).toHaveTextContent('Theme');
    const copy = container.cloneNode(true) as HTMLElement;
    copy.querySelector('[data-testid="settings-language-th"]')?.parentElement?.remove();
    expect(visibleText(copy)).not.toMatch(THAI);
  });
});
