import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LicenseStatus } from '../../shared/ipc';
import { sanitizeProjectUpdate } from '../../electron/main/project-params';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { formatBytes, settingsErrorMessage } from '../../renderer/src/project/project';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { ProjectSettingsView } from '../../renderer/src/views/ProjectSettingsView';
import {
  SAMPLE_PROJECT_PATH,
  fail,
  installBridge,
  licenseBridge,
  ok,
  openProject,
  projectBridge,
  projectSettings,
  removeBridge,
  status,
} from '../helpers/bridge';

const ALL_TASKS = {
  'forge.task.classification': true,
  'forge.task.detection': true,
  'forge.task.segmentation': true,
};
const ACTIVE = status({ state: 'active', usable: true, features: ALL_TASKS });
const LITE = status({
  state: 'active',
  usable: true,
  features: { ...ALL_TASKS, 'forge.task.segmentation': false },
});
const EXPIRED = status({ state: 'expired', usable: false, read_only: true, features: {} });

function ctx(s: LicenseStatus | null): LicenseContextValue {
  return { status: s, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

/** Renders the page with a Project already open in the engine. */
function setup(s: LicenseStatus = ACTIVE, configure?: (p: ReturnType<typeof projectBridge>) => void) {
  const project = projectBridge();
  project.current.mockResolvedValue(ok(openProject()));
  configure?.(project);
  installBridge(licenseBridge(s), undefined, project);
  render(
    <ProjectProvider>
      <ProjectSettingsView license={ctx(s)} />
    </ProjectProvider>,
  );
  return project;
}

afterEach(() => {
  removeBridge();
});

describe('project update request validation (main process)', () => {
  it('accepts only name and / or a known task', () => {
    expect(sanitizeProjectUpdate({ name: 'A' })).toEqual({ name: 'A' });
    expect(sanitizeProjectUpdate({ task: 'classification' })).toEqual({ task: 'classification' });
    expect(sanitizeProjectUpdate({ name: 'A', task: 'detection' })).toEqual({ name: 'A', task: 'detection' });
    for (const bad of [
      null,
      'A',
      {},
      { name: '' },
      { name: 'x'.repeat(161) },
      { name: 7 },
      { task: 'pose' },
      { task: null },
      { name: 'A', path: 'C:\\other' },
      ['A'],
    ])
      expect(sanitizeProjectUpdate(bad)).toBeNull();
  });
});

describe('settings messages', () => {
  it('explain every settings error', () => {
    for (const code of [
      'BT-ENG-2004',
      'BT-ENG-2006',
      'BT-ENG-2007',
      'BT-ENG-2008',
      'BT-ENG-2011',
      'BT-ENG-2012',
      'BT-ENG-2013',
    ])
      expect(settingsErrorMessage({ code, message: 'x' })).not.toBe('x');
    expect(
      settingsErrorMessage({ code: 'BT-ENG-2014', message: 'x', read_only_reason: 'licence' }),
    ).toContain('หมดอายุ');
    expect(settingsErrorMessage({ code: 'BT-ENG-2001', message: 'x', reason: 'reserved' })).toContain('สงวน');
  });

  it('formats sizes as Windows does', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB');
    expect(formatBytes(-1)).toBe('-');
  });
});

describe('Project Settings page', () => {
  it('without an open project it points to the home page', async () => {
    installBridge(licenseBridge(ACTIVE));
    render(
      <ProjectProvider>
        <ProjectSettingsView license={ctx(ACTIVE)} />
      </ProjectProvider>,
    );
    expect(await screen.findByTestId('project-settings-none')).toHaveTextContent('ยังไม่ได้เปิด Project');
  });

  it('shows the project details', async () => {
    setup(ACTIVE, (p) => {
      p.settings.mockResolvedValue(ok(projectSettings({ images: 1200, annotations: 3400, classes: 3 })));
    });
    const details = await screen.findByTestId('project-settings-details');
    expect(within(details).getByText(SAMPLE_PROJECT_PATH)).toBeInTheDocument();
    expect(details.querySelector('[data-key="images"] dd')).toHaveTextContent('1,200');
    expect(details.querySelector('[data-key="annotations"] dd')).toHaveTextContent('3,400');
    expect(details.querySelector('[data-key="size"] dd')).toHaveTextContent('148 KB · 3 ไฟล์');
    expect(details.querySelector('[data-key="task"] dd')).toHaveTextContent('Object Detection');
  });

  it('a very large project says the size is at least the counted part', async () => {
    setup(ACTIVE, (p) => {
      p.settings.mockResolvedValue(ok(projectSettings({ size_complete: false, size_files: 200000 })));
    });
    const details = await screen.findByTestId('project-settings-details');
    expect(details.querySelector('[data-key="size"] dd')).toHaveTextContent('มากกว่า');
  });

  it('renames the project; save is enabled only for a valid change', async () => {
    const project = setup();
    const user = userEvent.setup();
    const name = await screen.findByTestId('project-settings-name');
    const save = screen.getByTestId('project-settings-save');
    expect(save).toBeDisabled(); // nothing changed yet
    await user.clear(name);
    expect(save).toBeDisabled();
    await user.type(name, 'bad/name');
    expect(screen.getByText(/ใช้ตัวอักษร/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.clear(name);
    await user.type(name, 'Line Check ตัวอย่าง');
    expect(save).toBeEnabled();
    await user.click(save);
    expect(project.update).toHaveBeenCalledWith({ name: 'Line Check ตัวอย่าง' });
    expect(await screen.findByTestId('project-settings-saved')).toHaveTextContent('บันทึกแล้ว');
    expect(project.recent).toHaveBeenCalledTimes(2); // the recent list shows the new name
  });

  it('changes the task while the project is empty; tasks outside the licence cannot be picked', async () => {
    const project = setup(LITE);
    const user = userEvent.setup();
    const seg = await screen.findByTestId('project-settings-task-instance-segmentation');
    expect(within(seg).getByRole('radio')).toBeDisabled();
    expect(seg).toHaveTextContent('ไม่รวมในสิทธิ์ของคุณ');
    await user.click(within(screen.getByTestId('project-settings-task-classification')).getByRole('radio'));
    await user.click(screen.getByTestId('project-settings-save'));
    expect(project.update).toHaveBeenCalledWith({ task: 'classification' });
  });

  it('the task is locked once the project has annotations or training runs', async () => {
    setup(ACTIVE, (p) => {
      p.settings.mockResolvedValue(ok(projectSettings({ task_locked: true, annotations: 5 })));
    });
    expect(await screen.findByTestId('project-settings-task-locked')).toBeInTheDocument();
    for (const t of ['classification', 'detection', 'instance-segmentation'])
      expect(within(screen.getByTestId(`project-settings-task-${t}`)).getByRole('radio')).toBeDisabled();
    expect(screen.getByTestId('project-settings-name')).toBeEnabled(); // renaming still works
  });

  it('a read-only project can be viewed but not changed', async () => {
    setup(EXPIRED, (p) => {
      p.current.mockResolvedValue(ok(openProject({ read_only: true, read_only_reason: 'licence' })));
      p.settings.mockResolvedValue(ok(projectSettings({ read_only: true, read_only_reason: 'licence' })));
    });
    expect(await screen.findByTestId('project-settings-read-only')).toHaveTextContent('หมดอายุ');
    expect(screen.getByTestId('project-settings-name')).toBeDisabled();
    expect(screen.getByTestId('project-settings-save')).toBeDisabled();
    expect(screen.getByTestId('project-settings-details')).toBeInTheDocument();
  });

  it('an engine refusal is explained and nothing is shown as saved', async () => {
    setup(ACTIVE, (p) => {
      p.update.mockResolvedValue(fail('BT-ENG-2012'));
    });
    const user = userEvent.setup();
    await user.click(
      within(await screen.findByTestId('project-settings-task-classification')).getByRole('radio'),
    );
    await user.click(screen.getByTestId('project-settings-save'));
    expect(await screen.findByTestId('project-settings-error')).toHaveTextContent('เปลี่ยนประเภทงานไม่ได้');
    expect(screen.queryByTestId('project-settings-saved')).toBeNull();
  });

  it('a failed read can be retried', async () => {
    const project = setup(ACTIVE, (p) => {
      p.settings.mockResolvedValueOnce(fail('BT-ENG-2011'));
    });
    const user = userEvent.setup();
    expect(await screen.findByTestId('project-settings-load-error')).toHaveTextContent('เสียหาย');
    await user.click(screen.getByRole('button', { name: 'ลองอีกครั้ง' }));
    expect(await screen.findByTestId('project-settings-details')).toBeInTheDocument();
    await waitFor(() => {
      expect(project.settings).toHaveBeenCalledTimes(2);
    });
  });
});
