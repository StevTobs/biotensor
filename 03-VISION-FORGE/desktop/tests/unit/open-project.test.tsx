import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LicenseStatus } from '../../shared/ipc';
import { ProjectLocations, projectPathOf, sanitizeOpenProject } from '../../electron/main/project-params';
import { App } from '../../renderer/src/App';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { openErrorMessage, readOnlyMessage } from '../../renderer/src/project/project';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { HomeView } from '../../renderer/src/views/HomeView';
import {
  ACTIVE_LITE,
  SAMPLE_PROJECT_PATH,
  appInfo,
  fail,
  installBridge,
  licenseBridge,
  ok,
  openProject,
  projectBridge,
  removeBridge,
  status,
} from '../helpers/bridge';

const ACTIVE = status({ state: 'active', usable: true, features: { 'forge.task.detection': true } });
const EXPIRED = status({ state: 'expired', usable: false, read_only: true, features: {} });

function ctx(s: LicenseStatus | null): LicenseContextValue {
  return { status: s, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

function renderHome(s: LicenseStatus | null = ACTIVE) {
  return render(
    <ProjectProvider>
      <HomeView license={ctx(s)} info={appInfo} />
    </ProjectProvider>,
  );
}

afterEach(() => {
  removeBridge();
});

// ---------------------------------------------------------------- main process

describe('open project request validation (main process)', () => {
  it('opens only folders the user picked or that were created / opened in this session', () => {
    const projects = new ProjectLocations('win32');
    const picked = projects.allow('D:\\Data\\Shrimp HP');
    expect(sanitizeOpenProject(picked, projects)).toBe(picked);
    expect(sanitizeOpenProject('d:\\data\\shrimp hp', projects)).not.toBeNull(); // Windows: case-insensitive
    for (const bad of [
      'D:\\Data',
      'D:\\Data\\Other',
      `${picked}\\..\\Other`,
      'relative',
      `${picked}\0`,
      5,
      null,
      '',
      'x'.repeat(2000),
    ])
      expect(sanitizeOpenProject(bad, projects)).toBeNull();
  });

  it('a created or reported project path becomes openable only when absolute', () => {
    expect(projectPathOf({ path: 'C:\\P\\A', name: 'A' })).toBe('C:\\P\\A');
    for (const bad of [null, 'x', { path: 'relative' }, { path: 5 }, []])
      expect(projectPathOf(bad)).toBeNull();
  });
});

// ---------------------------------------------------------------- messages

describe('open project messages', () => {
  it('explain every open error and read-only reason', () => {
    for (const code of ['BT-ENG-2003', 'BT-ENG-2007', 'BT-ENG-2009', 'BT-ENG-2011'])
      expect(openErrorMessage({ code, message: '' })).not.toContain('เกิดข้อผิดพลาด');
    expect(openErrorMessage({ code: 'BT-ENG-2010', message: '', same_computer: true })).toContain('อีกหน้าต่าง');
    expect(openErrorMessage({ code: 'BT-ENG-2010', message: '', same_computer: false })).toContain('เครื่องอื่น');
    expect(readOnlyMessage('licence')).toContain('หมดอายุ');
  });

  it('B-06: a file held open by another program says so and asks to try again', () => {
    const lockBusy = openErrorMessage({
      code: 'BT-ENG-2010',
      message: '',
      same_computer: true,
      reason: 'file_busy',
    });
    expect(lockBusy).toContain('โปรแกรมอื่น');
    expect(lockBusy).toContain('ลองอีกครั้ง');
    expect(lockBusy).not.toContain('อีกหน้าต่าง');
    const licenceBusy = openErrorMessage({ code: 'BT-ENG-1005', message: '' });
    expect(licenceBusy).toContain('โปรแกรมอื่น');
    expect(licenceBusy).not.toContain('เกิดข้อผิดพลาด');
  });

  it('read-only reasons', () => {
    expect(readOnlyMessage('newer_schema')).toContain('รุ่นที่ใหม่กว่า');
    expect(readOnlyMessage('folder_read_only')).toContain('เขียนไม่ได้');
  });
});

// ---------------------------------------------------------------- Home Dashboard

describe('Open Project on the Home Dashboard', () => {
  it('opens a folder chosen in the dialog and shows it', async () => {
    const project = projectBridge();
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    expect(project.chooseProject).toHaveBeenCalled();
    expect(project.open).toHaveBeenCalledWith(SAMPLE_PROJECT_PATH);
    const card = await screen.findByTestId('home-project-open');
    expect(within(card).getByTestId('home-project-name')).toHaveTextContent('Shrimp HP (ตัวอย่าง)');
    expect(card).toHaveTextContent('Object Detection');
    expect(screen.getByTestId('home-project-path')).toHaveTextContent(SAMPLE_PROJECT_PATH);
    expect(screen.queryByTestId('home-project-read-only')).toBeNull();
  });

  it('cancelling the dialog opens nothing', async () => {
    const project = projectBridge();
    project.chooseProject.mockResolvedValueOnce(null);
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    expect(project.open).not.toHaveBeenCalled();
    expect(screen.queryByTestId('home-project-open')).toBeNull();
  });

  it.each([
    ['BT-ENG-2009', {}, 'ไม่ใช่ Project ของ Vision Forge'],
    ['BT-ENG-2011', {}, 'เสียหาย'],
    ['BT-ENG-2003', {}, 'ไม่พบโฟลเดอร์'],
    ['BT-ENG-0002', {}, 'ไม่ตอบสนอง'],
  ])('error %s is explained', async (code, extra, text) => {
    const project = projectBridge();
    project.open.mockResolvedValueOnce(fail(code, extra));
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    expect(await screen.findByTestId('home-project-error')).toHaveTextContent(text);
    expect(screen.queryByTestId('home-project-open')).toBeNull();
  });

  it('a project open in another window is explained', async () => {
    const project = projectBridge();
    project.open.mockResolvedValueOnce({
      ok: false,
      error: { code: 'BT-ENG-2010', message: '', same_computer: true },
    });
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    expect(await screen.findByTestId('home-project-error')).toHaveTextContent('อีกหน้าต่างหนึ่ง');
  });

  it('expired licence: open is allowed and the project shows as read-only; create is not', async () => {
    const project = projectBridge();
    project.open.mockResolvedValueOnce(ok(openProject({ read_only: true, read_only_reason: 'licence' })));
    installBridge(licenseBridge(EXPIRED), undefined, project);
    const user = userEvent.setup();
    renderHome(EXPIRED);
    expect(screen.getByTestId('home-create-project')).toBeDisabled();
    await user.click(screen.getByTestId('home-open-project'));
    expect(await screen.findByTestId('home-project-read-only')).toHaveTextContent('หมดอายุ');
  });

  it('a project made by a newer app shows why it is read-only', async () => {
    const project = projectBridge();
    project.open.mockResolvedValueOnce(
      ok(openProject({ read_only: true, read_only_reason: 'newer_schema' })),
    );
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    expect(await screen.findByTestId('home-project-read-only')).toHaveTextContent('รุ่นที่ใหม่กว่า');
  });

  it('a task outside the licence is explained (decided by has(), not edition)', async () => {
    const project = projectBridge();
    project.open.mockResolvedValueOnce(
      ok(openProject({ task: 'instance-segmentation', task_included: false })),
    );
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    expect(await screen.findByTestId('home-project-task-locked')).toHaveTextContent('Train ไม่ได้');
  });

  it('close project returns to no open project', async () => {
    const project = projectBridge();
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-open-project'));
    await user.click(await screen.findByTestId('home-close-project'));
    expect(project.close).toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId('home-project-open')).toBeNull();
    });
  });

  it('create then open fails: says the project was created and why it did not open', async () => {
    const project = projectBridge();
    project.open.mockResolvedValueOnce(fail('BT-ENG-2011'));
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByTestId('home-create-project'));
    await waitFor(() => {
      expect(screen.getByTestId('project-location')).not.toHaveTextContent('กำลังเตรียม');
    });
    await user.type(screen.getByTestId('project-name-input'), 'New');
    await user.click(screen.getByTestId('project-create-submit'));
    const alert = await screen.findByTestId('home-project-error');
    expect(alert).toHaveTextContent('สร้าง Project New แล้ว');
    expect(alert).toHaveTextContent('เสียหาย');
  });
});

// ---------------------------------------------------------------- whole app

describe('open project in the shell', () => {
  it('header and window title show the open project; a reload keeps it (engine still has it open)', async () => {
    const project = projectBridge();
    project.current.mockResolvedValue(ok(openProject({ read_only: true, read_only_reason: 'licence' })));
    installBridge(licenseBridge(ACTIVE_LITE), undefined, project);
    render(<App />);
    const header = await screen.findByTestId('project-name');
    await waitFor(() => {
      expect(header).toHaveTextContent('Shrimp HP (ตัวอย่าง)');
    });
    expect(header).toHaveTextContent('อ่านอย่างเดียว');
    expect(header).toHaveAttribute('title', SAMPLE_PROJECT_PATH);
    expect(document.title).toContain('Shrimp HP (ตัวอย่าง)');
  });

  it('without an open project the header says so', async () => {
    installBridge(licenseBridge(ACTIVE_LITE));
    render(<App />);
    expect(await screen.findByTestId('project-name')).toHaveTextContent('ยังไม่ได้เปิด Project');
  });
});
