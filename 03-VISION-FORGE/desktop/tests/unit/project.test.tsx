import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LicenseStatus } from '../../shared/ipc';
import { ProjectLocations, sanitizeCreateProject } from '../../electron/main/project-params';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { LINKS } from '../../renderer/src/license/messages';
import {
  NAME_MAX,
  TASK_OPTIONS,
  nameProblem,
  previewPath,
  projectErrorMessage,
} from '../../renderer/src/project/project';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { HomeView } from '../../renderer/src/views/HomeView';
import {
  SAMPLE_LOCATION,
  appInfo,
  fail,
  installBridge,
  licenseBridge,
  projectBridge,
  removeBridge,
  status,
} from '../helpers/bridge';

const CATALOG = path.resolve(
  __dirname,
  '../../../../02-LICENSE-MANAGER/server/src/bt_license_server/catalog/entitlements.v1.json',
);

const ALL_TASKS = {
  'forge.task.classification': true,
  'forge.task.detection': true,
  'forge.task.segmentation': true,
};
const ACTIVE = status({ state: 'active', usable: true, edition: 'professional', features: ALL_TASKS });
const NO_SEG = status({
  state: 'active',
  usable: true,
  edition: 'lite',
  features: { ...ALL_TASKS, 'forge.task.segmentation': false },
});

function ctx(s: LicenseStatus | null): LicenseContextValue {
  return { status: s, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

beforeEach(() => {
  const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  proto.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  removeBridge();
});

// ---------------------------------------------------------------- main process

describe('create project request validation (main process)', () => {
  const locations = new ProjectLocations('win32');
  const allowed = locations.allow('C:\\Users\\sample\\Documents\\BIOTENSOR Projects');

  it('accepts a request inside a folder the user chose (case-insensitive on Windows)', () => {
    expect(sanitizeCreateProject({ name: 'A', task: 'detection', location: allowed }, locations)).toEqual({
      name: 'A',
      task: 'detection',
      location: allowed,
    });
    expect(
      sanitizeCreateProject({ name: 'A', task: 'detection', location: allowed.toUpperCase() }, locations),
    ).not.toBeNull();
  });

  it('refuses folders the user did not choose, including tricks with ..', () => {
    for (const location of [
      'C:\\Windows\\System32',
      'C:\\Users\\sample\\Documents',
      `${allowed}\\..\\..`,
      'relative\\folder',
      `${allowed}\0x`,
      'x'.repeat(2000),
    ])
      expect(sanitizeCreateProject({ name: 'A', task: 'detection', location }, locations)).toBeNull();
  });

  it('refuses unknown tasks and malformed values', () => {
    const base = { name: 'A', task: 'detection', location: allowed };
    for (const bad of [
      null,
      'text',
      [],
      { ...base, task: 'segmentation' },
      { ...base, task: 1 },
      { ...base, name: '' },
      { ...base, name: 5 },
      { ...base, name: 'x'.repeat(161) },
      { ...base, location: 7 },
    ])
      expect(sanitizeCreateProject(bad, locations)).toBeNull();
  });

  it('drops any extra field', () => {
    expect(
      sanitizeCreateProject({ name: 'A', task: 'detection', location: allowed, x: 1 }, locations),
    ).toEqual({
      name: 'A',
      task: 'detection',
      location: allowed,
    });
  });
});

// ---------------------------------------------------------------- name rules (same as the engine host)

describe('project name rules', () => {
  it.each([
    ['', 'ใส่ชื่อ Project'],
    ['   ', 'ใส่ชื่อ Project'],
    ['x'.repeat(NAME_MAX + 1), 'ไม่เกิน'],
    ['a/b', 'ไม่ได้'],
    ['what?', 'ไม่ได้'],
    ['tab\there', 'ไม่ได้'],
    ['dots.', 'จุด'],
    ['CON', 'สงวน'],
    ['nul.txt', 'สงวน'],
  ])('%j is refused', (name, text) => {
    expect(nameProblem(name)).toContain(text);
  });

  it('accepts Thai, spaces inside and exactly the maximum length (counted in characters)', () => {
    expect(nameProblem('กุ้ง ตับอ่อน ชุดที่ 1')).toBeNull();
    expect(nameProblem('x'.repeat(NAME_MAX))).toBeNull();
    expect(nameProblem('🦐'.repeat(NAME_MAX))).toBeNull(); // 80 code points, 160 UTF-16 units
  });

  it('task options use the feature keys of the BT-03 catalog', () => {
    const catalog = JSON.parse(readFileSync(CATALOG, 'utf8')) as { features: Record<string, unknown> };
    for (const o of TASK_OPTIONS) expect(Object.keys(catalog.features)).toContain(o.feature);
  });

  it('error messages cover the engine project codes', () => {
    for (const code of ['2002', '2003', '2004', '2005', '2006', '2007', '2008'])
      expect(projectErrorMessage({ code: `BT-ENG-${code}`, message: '' })).not.toContain('เกิดข้อผิดพลาด');
    expect(projectErrorMessage({ code: 'BT-ENG-2001', message: '', reason: 'reserved' })).toContain('สงวน');
    expect(previewPath('C:\\Data\\', ' A ')).toBe('C:\\Data\\A');
    expect(previewPath('/home/sample', 'A')).toBe('/home/sample/A');
  });
});

// ---------------------------------------------------------------- dialog on the Home Dashboard

function renderHome(s: LicenseStatus | null) {
  return render(
    <ProjectProvider>
      <HomeView license={ctx(s)} info={appInfo} />
    </ProjectProvider>,
  );
}

async function openDialog(s: LicenseStatus = ACTIVE) {
  const user = userEvent.setup();
  renderHome(s);
  await user.click(screen.getByTestId('home-create-project'));
  await waitFor(() => {
    expect(screen.getByTestId('project-location')).toHaveTextContent(SAMPLE_LOCATION);
  });
  return user;
}

describe('Create Project dialog', () => {
  it('creates a project in the default folder and shows where it is', async () => {
    const project = projectBridge();
    installBridge(licenseBridge(), undefined, project);
    const user = await openDialog();
    await user.type(screen.getByTestId('project-name-input'), 'Shrimp HP (ตัวอย่าง)');
    await user.click(screen.getByTestId('project-task-instance-segmentation'));
    expect(screen.getByTestId('project-path-preview')).toHaveTextContent(
      `${SAMPLE_LOCATION}\\Shrimp HP (ตัวอย่าง)`,
    );
    await user.click(screen.getByTestId('project-create-submit'));

    expect(project.create).toHaveBeenCalledWith({
      name: 'Shrimp HP (ตัวอย่าง)',
      task: 'instance-segmentation',
      location: SAMPLE_LOCATION,
    });
    // A new Project opens straight away
    expect(project.open).toHaveBeenCalledWith(`${SAMPLE_LOCATION}\\Shrimp HP (ตัวอย่าง)`);
    expect(await screen.findByTestId('home-project-open')).toBeInTheDocument();
    expect(screen.getByTestId('home-project-path')).toHaveTextContent(
      `${SAMPLE_LOCATION}\\Shrimp HP (ตัวอย่าง)`,
    );
    expect(screen.queryByTestId('create-project-dialog')).toBeNull();
  });

  it('uses a folder picked in the folder dialog; cancelling keeps the current one', async () => {
    const project = projectBridge();
    project.chooseLocation.mockResolvedValueOnce(null).mockResolvedValueOnce('D:\\Sample Data');
    installBridge(licenseBridge(), undefined, project);
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: 'เลือกโฟลเดอร์…' }));
    expect(screen.getByTestId('project-location')).toHaveTextContent(SAMPLE_LOCATION);
    await user.click(screen.getByRole('button', { name: 'เลือกโฟลเดอร์…' }));
    expect(screen.getByTestId('project-location')).toHaveTextContent('D:\\Sample Data');
    await user.type(screen.getByTestId('project-name-input'), 'P1');
    await user.click(screen.getByTestId('project-create-submit'));
    expect(project.create).toHaveBeenCalledWith({
      name: 'P1',
      task: 'classification',
      location: 'D:\\Sample Data',
    });
  });

  it('shows a name problem while typing and does not send an invalid name', async () => {
    const project = projectBridge();
    installBridge(licenseBridge(), undefined, project);
    const user = await openDialog();
    await user.type(screen.getByTestId('project-name-input'), 'bad:name');
    expect(screen.getByTestId('project-name-help')).toHaveTextContent('ไม่ได้');
    expect(screen.getByTestId('project-name-input')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('project-create-submit')).toBeDisabled();
    expect(project.create).not.toHaveBeenCalled();
  });

  it('a task the licence does not include cannot be chosen, with a way to contact sales', async () => {
    const bridge = installBridge();
    const user = await openDialog(NO_SEG);
    const seg = screen.getByTestId('project-task-instance-segmentation');
    expect(seg).toHaveAttribute('data-included', 'false');
    expect(seg.querySelector('input')).toBeDisabled();
    expect(seg).toHaveTextContent('ไม่รวมในสิทธิ์ของคุณ');
    expect(screen.getByTestId('project-task-classification').querySelector('input')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'ต้องการงานประเภทอื่น · ติดต่อฝ่ายขาย' }));
    expect(bridge.shell.openExternal).toHaveBeenCalledWith(LINKS.contactSales);
  });

  it('missing task keys mean not included (decided by feature keys, not edition)', async () => {
    installBridge();
    const enterpriseNamedButEmpty = status({
      state: 'active',
      usable: true,
      edition: 'enterprise',
      features: {},
    });
    await openDialog(enterpriseNamedButEmpty);
    for (const o of TASK_OPTIONS)
      expect(screen.getByTestId(`project-task-${o.task}`)).toHaveAttribute('data-included', 'false');
    expect(screen.getByTestId('project-create-submit')).toBeDisabled();
  });

  it.each([
    ['BT-ENG-2002', 'มีโฟลเดอร์หรือไฟล์ชื่อนี้อยู่แล้ว'],
    ['BT-ENG-2004', 'พื้นที่ดิสก์ไม่พอ'],
    ['BT-ENG-2003', 'เขียนไฟล์ในตำแหน่งนี้ไม่ได้'],
    ['BT-ENG-0003', 'AI Engine หยุดทำงาน'],
  ])('engine error %s is explained and the dialog stays open', async (code, text) => {
    const project = projectBridge();
    project.create.mockResolvedValueOnce(fail(code));
    installBridge(licenseBridge(), undefined, project);
    const user = await openDialog();
    await user.type(screen.getByTestId('project-name-input'), 'Taken');
    await user.click(screen.getByTestId('project-create-submit'));
    expect(await screen.findByTestId('project-error')).toHaveTextContent(text);
    expect(screen.getByTestId('create-project-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('project-name-input')).toHaveValue('Taken');
  });

  it('a double click sends one request', async () => {
    const project = projectBridge();
    let finish: () => void = () => undefined;
    project.create.mockImplementationOnce(
      (req) =>
        new Promise((resolve) => {
          finish = () => {
            resolve({
              ok: true,
              value: {
                id: 'x',
                name: req.name,
                task: req.task,
                path: 'p',
                created_at: '',
                schema_version: 1,
              },
            });
          };
        }),
    );
    installBridge(licenseBridge(), undefined, project);
    const user = await openDialog();
    await user.type(screen.getByTestId('project-name-input'), 'Once');
    const submit = screen.getByTestId('project-create-submit');
    await user.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('กำลังสร้าง');
    await user.click(submit);
    finish();
    await screen.findByTestId('home-project-open');
    expect(project.create).toHaveBeenCalledTimes(1);
  });

  it('the default folder being unavailable is explained', async () => {
    const project = projectBridge();
    project.defaultLocation.mockResolvedValueOnce(fail('BT-ENG-2003'));
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome(ACTIVE);
    await user.click(screen.getByTestId('home-create-project'));
    expect(await screen.findByText('เขียนไฟล์ในตำแหน่งนี้ไม่ได้ เลือกโฟลเดอร์อื่นที่มีสิทธิ์เขียน')).toBeVisible();
    expect(screen.getByTestId('project-create-submit')).toBeDisabled();
  });

  it('cancel closes without creating', async () => {
    const project = projectBridge();
    installBridge(licenseBridge(), undefined, project);
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: 'ยกเลิก' }));
    expect(screen.queryByTestId('create-project-dialog')).toBeNull();
    expect(project.create).not.toHaveBeenCalled();
  });

  it('expired (read-only) licence: the create button is disabled', () => {
    installBridge();
    const expired = status({ state: 'expired', usable: false, read_only: true, features: {} });
    renderHome(expired);
    expect(screen.getByTestId('home-create-project')).toBeDisabled();
    expect(screen.getByText(/สร้าง Project ใหม่ไม่ได้/)).toBeVisible();
  });

  it('nothing about the project is sent through the licence bridge', async () => {
    const license = licenseBridge();
    installBridge(license);
    const user = await openDialog();
    await user.type(screen.getByTestId('project-name-input'), 'Private');
    await user.click(screen.getByTestId('project-create-submit'));
    await screen.findByTestId('home-project-open');
    const { checkUpdate, ...rest } = license;
    for (const fn of Object.values(rest)) expect(vi.mocked(fn)).not.toHaveBeenCalled();
    // Home's update check (BT-06.03.10) sends no arguments at all, so nothing about the project
    for (const args of checkUpdate.mock.calls) expect(args).toEqual([]);
  });
});
