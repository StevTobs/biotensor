import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { StatusBar } from '../../renderer/src/shell/StatusBar';
import { DatasetView } from '../../renderer/src/views/DatasetView';
import { HomeView } from '../../renderer/src/views/HomeView';
import {
  ACTIVE_LITE,
  appInfo,
  fakeWork,
  installBridge,
  licenseBridge,
  ok,
  openProject,
  projectBridge,
  removeBridge,
  workBridge,
} from '../helpers/bridge';

const ctx: LicenseContextValue = {
  status: ACTIVE_LITE,
  engineError: null,
  loading: false,
  refresh: async () => null,
  apply: () => undefined,
};

afterEach(() => {
  removeBridge();
});

describe('Auto Save (BT-04.01.10)', () => {
  it('status bar says changes save automatically and shows the time after a change', async () => {
    installBridge(licenseBridge(ACTIVE_LITE), undefined, projectBridge(), workBridge(fakeWork()));
    render(
      <>
        <StatusBar info={appInfo} license={ctx} />
        <DatasetView project={openProject({ task: 'classification' })} />
      </>,
    );
    expect(screen.getByTestId('status-saved')).toHaveTextContent('บันทึกอัตโนมัติ');
    expect(screen.getByTestId('status-saved')).not.toHaveTextContent('ล่าสุด');
    await userEvent.type(await screen.findByTestId('dataset-new-class'), 'ดี');
    await userEvent.click(screen.getByTestId('dataset-add-class'));
    await waitFor(() => expect(screen.getByTestId('status-saved')).toHaveTextContent('ล่าสุด'));
  });
});

describe('Crash Recovery (BT-04.01.11)', () => {
  it('tells the user what was cleaned up after an abnormal end', async () => {
    const project = projectBridge();
    project.current.mockResolvedValue(ok(openProject({ recovered: { interrupted_runs: 1, temp_files: 2 } })));
    installBridge(licenseBridge(ACTIVE_LITE), undefined, project);
    render(
      <ProjectProvider>
        <HomeView license={ctx} info={appInfo} />
      </ProjectProvider>,
    );
    const note = await screen.findByTestId('home-project-recovered');
    expect(note).toHaveTextContent('ปิดไม่ปกติ');
    expect(note).toHaveTextContent('1 รอบ');
    expect(note).toHaveTextContent('2 ไฟล์');
  });

  it('says nothing when there was nothing to recover', async () => {
    const project = projectBridge();
    project.current.mockResolvedValue(ok(openProject({ recovered: null })));
    installBridge(licenseBridge(ACTIVE_LITE), undefined, project);
    render(
      <ProjectProvider>
        <HomeView license={ctx} info={appInfo} />
      </ProjectProvider>,
    );
    await screen.findByTestId('home-project-name');
    expect(screen.queryByTestId('home-project-recovered')).toBeNull();
  });
});

describe('Project upgrade (BT-06.03.13)', () => {
  it('says the project was upgraded and where the copy is', async () => {
    const project = projectBridge();
    project.current.mockResolvedValue(
      ok(
        openProject({
          upgraded: {
            from_version: 1,
            to_version: 2,
            backup: 'upgrade-backups/project-v1-20261216T000000Z.db',
          },
        }),
      ),
    );
    installBridge(licenseBridge(ACTIVE_LITE), undefined, project);
    render(
      <ProjectProvider>
        <HomeView license={ctx} info={appInfo} />
      </ProjectProvider>,
    );
    const note = await screen.findByTestId('home-project-upgraded');
    expect(note).toHaveTextContent('1 เป็น 2');
    expect(note).toHaveTextContent('upgrade-backups/project-v1-');
  });

  it('explains a failed upgrade without blaming the user', async () => {
    const { openErrorMessage } = await import('../../renderer/src/project/project');
    expect(openErrorMessage({ code: 'BT-ENG-2015', message: 'x' })).toContain('ไม่ถูกแก้ไข');
  });
});

describe('Project rollback (BT-06.03.12)', () => {
  const newer = () =>
    openProject({
      read_only: true,
      read_only_reason: 'newer_schema',
      rollback: { file: 'upgrade-backups/project-v1-20261216T000000Z.db', schema_version: 1 },
    });

  function renderHome() {
    const project = projectBridge();
    project.current.mockResolvedValue(ok(newer()));
    installBridge(licenseBridge(ACTIVE_LITE), undefined, project);
    render(
      <ProjectProvider>
        <HomeView license={ctx} info={appInfo} />
      </ProjectProvider>,
    );
    return project;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers to go back, asks first, and says where the newer database was kept', async () => {
    const project = renderHome();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await userEvent.click(await screen.findByTestId('home-project-rollback'));
    expect(confirm.mock.calls[0]?.[0]).toContain('upgrade-backups');
    expect(project.rollbackUpgrade).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('home-project-rolled-back')).toHaveTextContent('before-rollback');
    await waitFor(() => expect(project.open).toHaveBeenCalled());
  });

  it('does nothing when the user says no', async () => {
    const project = renderHome();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(await screen.findByTestId('home-project-rollback'));
    expect(project.rollbackUpgrade).not.toHaveBeenCalled();
  });

  it('explains when there is no usable copy', async () => {
    const project = renderHome();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    project.rollbackUpgrade.mockResolvedValueOnce({
      ok: false,
      error: { code: 'BT-ENG-2016', message: 'no copy' },
    });
    await userEvent.click(await screen.findByTestId('home-project-rollback'));
    expect(await screen.findByTestId('home-project-rollback-error')).toHaveTextContent('ย้อนกลับไม่ได้');
  });

  it('no offer without a pre-upgrade copy', async () => {
    const project = projectBridge();
    project.current.mockResolvedValue(ok(openProject({ read_only: true, read_only_reason: 'newer_schema' })));
    installBridge(licenseBridge(ACTIVE_LITE), undefined, project);
    render(
      <ProjectProvider>
        <HomeView license={ctx} info={appInfo} />
      </ProjectProvider>,
    );
    await screen.findByTestId('home-project-read-only');
    expect(screen.queryByTestId('home-project-rollback')).toBeNull();
  });
});
