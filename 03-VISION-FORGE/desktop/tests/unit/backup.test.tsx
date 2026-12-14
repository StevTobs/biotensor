import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { BackupResult, JobInfo } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { ProjectSettingsView } from '../../renderer/src/views/ProjectSettingsView';
import {
  fail,
  fakeWork,
  installBridge,
  licenseBridge,
  ok,
  openProject,
  projectBridge,
  removeBridge,
  status,
  workBridge,
} from '../helpers/bridge';

const JOB = '7a3c2f4e-0000-4000-8000-0000000000b1';
const ACTIVE = status({ state: 'active', usable: true, features: { 'forge.task.detection': true } });
const ctx: LicenseContextValue = {
  status: ACTIVE,
  engineError: null,
  loading: false,
  refresh: async () => null,
  apply: () => undefined,
};

function job(over: Partial<JobInfo<BackupResult>>): JobInfo<BackupResult> {
  return {
    id: JOB,
    kind: 'backup',
    status: 'running',
    progress: 0.4,
    detail: {},
    result: null,
    error: null,
    ...over,
  };
}

function setup(
  backupJob: JobInfo<BackupResult> | null,
  configure?: (p: ReturnType<typeof projectBridge>) => void,
) {
  const project = projectBridge();
  project.current.mockResolvedValue(ok(openProject()));
  configure?.(project);
  const jobs = new Map<string, JobInfo>(backupJob ? [[JOB, backupJob]] : []);
  installBridge(licenseBridge(ACTIVE), undefined, project, workBridge(fakeWork({ jobs })));
  render(
    <ProjectProvider>
      <ProjectSettingsView license={ctx} />
    </ProjectProvider>,
  );
  return project;
}

afterEach(() => {
  removeBridge();
});

describe('Project backup (BT-04.01.08)', () => {
  it('shows when the last backup was made, or that there is none', async () => {
    setup(null);
    expect(await screen.findByText('ยังไม่เคย')).toBeInTheDocument();
  });

  it('starts a backup through the bridge and reports the checked file', async () => {
    const project = setup(
      job({
        status: 'completed',
        progress: 1,
        result: {
          file: 'Sample-backup-20261214-120000.zip',
          folder: 'C:\\Users\\sample\\Documents',
          bytes: 2048,
          files: 12,
          created_at: '2026-12-14T12:00:00Z',
        },
      }),
    );
    await userEvent.click(await screen.findByTestId('project-backup-start'));
    expect(project.backup).toHaveBeenCalledTimes(1);
    const done = await screen.findByTestId('project-backup-done');
    expect(done).toHaveTextContent('Sample-backup-20261214-120000.zip');
    expect(done).toHaveTextContent('12 ไฟล์');
  });

  it('a cancelled folder dialog does nothing', async () => {
    const project = setup(null, (p) => p.backup.mockResolvedValue(null));
    await userEvent.click(await screen.findByTestId('project-backup-start'));
    expect(project.backup).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('project-backup-error')).toBeNull();
    expect(screen.getByTestId('project-backup-start')).toBeEnabled();
  });

  it('explains a refused backup in Thai', async () => {
    setup(null, (p) => p.backup.mockResolvedValue(fail('BT-ENG-2302')));
    await userEvent.click(await screen.findByTestId('project-backup-start'));
    expect(await screen.findByTestId('project-backup-error')).toHaveTextContent('พื้นที่ว่าง');
  });

  it('explains a failed backup job', async () => {
    setup(job({ status: 'failed', error: { code: 'BT-ENG-2304', message: 'x' } }));
    await userEvent.click(await screen.findByTestId('project-backup-start'));
    expect(await screen.findByTestId('project-backup-error')).toHaveTextContent('ไม่มีไฟล์ค้าง');
  });

  it('shows progress while running', async () => {
    setup(job({ status: 'running', progress: 0.4 }));
    await userEvent.click(await screen.findByTestId('project-backup-start'));
    expect(await screen.findByTestId('project-backup-progress')).toHaveTextContent('40');
    expect(screen.getByTestId('project-backup-start')).toBeDisabled();
  });
});
