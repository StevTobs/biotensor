import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LicenseStatus, RecentProject } from '../../shared/ipc';
import { ProjectLocations, recentPathsOf, sanitizeOpenProject } from '../../electron/main/project-params';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { ProjectProvider } from '../../renderer/src/project/ProjectContext';
import { HomeView } from '../../renderer/src/views/HomeView';
import {
  SAMPLE_LOCATION,
  appInfo,
  installBridge,
  licenseBridge,
  ok,
  openProject,
  projectBridge,
  removeBridge,
  status,
} from '../helpers/bridge';

const ACTIVE = status({ state: 'active', usable: true, features: { 'forge.task.detection': true } });
const NOT_ACTIVATED = status({ state: 'not_activated', usable: false, read_only: false, features: {} });

const A = `${SAMPLE_LOCATION}\\Shrimp HP (ตัวอย่าง)`;
const B = `${SAMPLE_LOCATION}\\Line Check (ตัวอย่าง)`;

function recent(overrides: Partial<RecentProject> = {}): RecentProject {
  return {
    path: A,
    name: 'Shrimp HP (ตัวอย่าง)',
    task: 'detection',
    opened_at: '2026-12-13T08:00:00Z',
    available: true,
    is_open: false,
    ...overrides,
  };
}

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

describe('recent projects in the main process', () => {
  it('takes only absolute paths from the engine reply', () => {
    expect(
      recentPathsOf({
        projects: [{ path: A }, { path: 'relative\\x' }, { path: 42 }, {}, null, { path: B }],
      }),
    ).toEqual([A, B]);
    expect(recentPathsOf(null)).toEqual([]);
    expect(recentPathsOf({ projects: 'nope' })).toEqual([]);
  });

  it('forget accepts only a path the engine listed (or the user picked)', () => {
    const openable = new ProjectLocations();
    expect(sanitizeOpenProject(A, openable)).toBeNull();
    for (const p of recentPathsOf({ projects: [{ path: A }] })) openable.allow(p);
    expect(sanitizeOpenProject(A, openable)).toBe(A);
    expect(sanitizeOpenProject(B, openable)).toBeNull();
    expect(sanitizeOpenProject({ path: A }, openable)).toBeNull();
  });
});

describe('Recent Projects on the Home Dashboard', () => {
  it('empty list says so, without a step badge', async () => {
    renderHome();
    const empty = await screen.findByTestId('home-recent-empty');
    expect(empty).toHaveTextContent('ยังไม่มี Project ที่เคยเปิดบนเครื่องนี้');
    expect(empty).not.toHaveTextContent('BT-04.01.06');
  });

  it('lists projects newest first with task and path, and opens one in one click', async () => {
    const project = projectBridge();
    project.recent.mockResolvedValue(
      ok({ projects: [recent(), recent({ path: B, name: 'Line Check (ตัวอย่าง)', task: 'classification' })] }),
    );
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    const list = await screen.findByTestId('home-recent-list');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Shrimp HP (ตัวอย่าง)');
    expect(items[0]).toHaveTextContent('Object Detection');
    expect(items[0]).toHaveTextContent(A);
    expect(items[1]).toHaveTextContent('Line Check (ตัวอย่าง)');
    await user.click(screen.getByRole('button', { name: 'เปิด Line Check (ตัวอย่าง)' }));
    expect(project.open).toHaveBeenCalledWith(B);
    expect(await screen.findByTestId('home-project-open')).toBeInTheDocument();
    await waitFor(() => {
      expect(project.recent).toHaveBeenCalledTimes(2); // refreshed after opening
    });
  });

  it('the open project is marked and has no open button', async () => {
    const project = projectBridge();
    project.recent.mockResolvedValue(ok({ projects: [recent({ is_open: true })] }));
    project.current.mockResolvedValue(ok(openProject()));
    installBridge(licenseBridge(), undefined, project);
    renderHome();
    const list = await screen.findByTestId('home-recent-list');
    expect(within(list).getByText('เปิดอยู่')).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /^เปิด / })).toBeNull();
  });

  it('a missing folder is marked and can be removed from the list (folder untouched)', async () => {
    const project = projectBridge();
    project.recent
      .mockResolvedValueOnce(ok({ projects: [recent({ available: false })] }))
      .mockResolvedValue(ok({ projects: [] }));
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    const list = await screen.findByTestId('home-recent-list');
    expect(within(list).getByText('ไม่พบโฟลเดอร์')).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /^เปิด / })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'ลบ Shrimp HP (ตัวอย่าง) ออกจากรายการ' }));
    expect(project.forgetRecent).toHaveBeenCalledWith(A);
    expect(project.open).not.toHaveBeenCalled();
    expect(await screen.findByTestId('home-recent-empty')).toBeInTheDocument();
  });

  it('a failed open refreshes the list (e.g. the folder was deleted meanwhile)', async () => {
    const project = projectBridge();
    project.recent.mockResolvedValue(ok({ projects: [recent()] }));
    project.open.mockResolvedValue({
      ok: false,
      error: { code: 'BT-ENG-2009', message: 'not a project', reason: 'missing' },
    });
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole('button', { name: 'เปิด Shrimp HP (ตัวอย่าง)' }));
    expect(await screen.findByTestId('home-project-error')).toBeInTheDocument();
    await waitFor(() => {
      expect(project.recent).toHaveBeenCalledTimes(2);
    });
  });

  it('without a usable licence the open button is disabled', async () => {
    const project = projectBridge();
    project.recent.mockResolvedValue(ok({ projects: [recent()] }));
    installBridge(licenseBridge(), undefined, project);
    renderHome(NOT_ACTIVATED);
    expect(await screen.findByRole('button', { name: 'เปิด Shrimp HP (ตัวอย่าง)' })).toBeDisabled();
  });

  it('closing the project refreshes the list', async () => {
    const project = projectBridge();
    project.current.mockResolvedValue(ok(openProject()));
    installBridge(licenseBridge(), undefined, project);
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByTestId('home-close-project'));
    await waitFor(() => {
      expect(project.recent).toHaveBeenCalledTimes(2);
    });
    expect(project.close).toHaveBeenCalled();
  });
});
