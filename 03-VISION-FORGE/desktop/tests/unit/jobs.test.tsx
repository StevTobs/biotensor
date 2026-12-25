import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobInfo } from '../../shared/ipc';
import { JobsButton } from '../../renderer/src/shell/JobsPanel';
import { sanitizeWorkParams } from '../../electron/main/work-params';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  projectBridge,
  removeBridge,
  status,
  workBridge,
} from '../helpers/bridge';

const job = (over: Partial<JobInfo>): JobInfo => ({
  id: 'j',
  kind: 'train',
  status: 'running',
  progress: 0.42,
  detail: {},
  result: null,
  error: null,
  started_at: 1_800_000_000,
  finished_at: null,
  ...over,
});

function setup(jobs: JobInfo[]) {
  const work = workBridge(fakeWork({ jobs: new Map(jobs.map((j) => [j.id, j])) }));
  installBridge(licenseBridge(status({ state: 'active', usable: true })), undefined, projectBridge(), work);
  return work;
}

afterEach(() => {
  removeBridge();
});

describe('BT-04.01.13 Background Job Manager', () => {
  it('shows how many jobs run and lists them with progress, status and errors', async () => {
    setup([
      job({ id: 'a', kind: 'train' }),
      job({ id: 'b', kind: 'backup', status: 'completed', progress: 1 }),
      job({
        id: 'c',
        kind: 'export',
        status: 'failed',
        error: { code: 'BT-ENG-3008', message: 'disk' },
      }),
    ]);
    render(<JobsButton />);
    const toggle = await screen.findByTestId('status-jobs');
    expect(toggle).toHaveTextContent('1 งานกำลังทำ');
    await userEvent.click(toggle);
    const items = within(screen.getByTestId('jobs-panel')).getAllByTestId('jobs-item');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Train โมเดล');
    expect(items[0]).toHaveTextContent('42%');
    expect(items[1]).toHaveTextContent('สำรองข้อมูล');
    expect(items[1]).toHaveTextContent('เสร็จแล้ว');
    expect(items[2]).toHaveTextContent('บันทึกโมเดลไม่ได้');
    expect(within(items[1]!).queryByTestId('jobs-cancel')).toBeNull();
  });

  it('cancels a running job through the host', async () => {
    const work = setup([job({ id: 'a', kind: 'import' })]);
    render(<JobsButton />);
    await userEvent.click(await screen.findByTestId('status-jobs'));
    const btn = screen.getByTestId('jobs-cancel');
    await userEvent.click(btn);
    await waitFor(() => expect(btn).toBeDisabled());
    expect(work.state.calls).toContainEqual({ method: 'job.cancel', params: { id: 'a' } });
  });

  it('says when nothing has run, and closes with Escape', async () => {
    setup([]);
    render(<JobsButton />);
    const toggle = await screen.findByTestId('status-jobs');
    expect(toggle).toHaveTextContent('ไม่มีงานที่กำลังทำ');
    await userEvent.click(toggle);
    expect(screen.getByTestId('jobs-empty')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('jobs-panel')).toBeNull();
  });

  it('renders nothing without the engine bridge', () => {
    const { container } = render(<JobsButton />);
    expect(container).toBeEmptyDOMElement();
  });

  it('job.list accepts only `active` as a boolean', () => {
    expect(sanitizeWorkParams('job.list', {})).toEqual({});
    expect(sanitizeWorkParams('job.list', { active: true })).toEqual({ active: true });
    expect(sanitizeWorkParams('job.list', { active: 'yes' })).toBeNull();
    expect(sanitizeWorkParams('job.list', { project: 'C:/x' })).toBeNull();
  });
});

describe('B-09 job history after a restart', () => {
  it('lists earlier jobs with their date and Project, and explains a job cut off by closing the app', async () => {
    const yesterday = Math.floor(Date.now() / 1000) - 26 * 3600;
    setup([
      job({
        id: 'a',
        status: 'completed',
        progress: 1,
        started_at: yesterday,
        project: 'C:\\Projects\\Sample A',
      }),
      job({
        id: 'b',
        kind: 'export',
        status: 'failed',
        started_at: yesterday - 60,
        project: 'C:/Projects/Sample B',
        error: { code: 'BT-ENG-2208', message: 'x', reason: 'interrupted' },
      }),
      job({ id: 'c', kind: 'ai_install', status: 'completed', progress: 1, project: '' }),
    ]);
    render(<JobsButton />);
    await userEvent.click(await screen.findByTestId('status-jobs'));
    const items = within(screen.getByTestId('jobs-panel')).getAllByTestId('jobs-item');
    expect(items[0]).toHaveTextContent('Sample A');
    expect(items[1]).toHaveTextContent('Sample B');
    expect(items[1]).toHaveTextContent('โปรแกรมปิดระหว่างทำงาน');
    expect(items[1]).not.toHaveTextContent('เสร็จแล้ว');
    expect(within(items[2]!).queryByTestId('jobs-project')).toBeNull();
    const day = new Date(yesterday * 1000).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
    expect(items[0]).toHaveTextContent(day);
  });
});
