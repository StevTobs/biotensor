import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobInfo } from '../../shared/ipc';
import { NotificationCenter } from '../../renderer/src/notify/NotificationCenter';
import { MAX_NOTICES, notify, resetNotices } from '../../renderer/src/notify/notifications';
import { JobsButton } from '../../renderer/src/shell/JobsPanel';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  projectBridge,
  removeBridge,
  status,
  workBridge,
} from '../helpers/bridge';

const finished = (over: Partial<JobInfo>): JobInfo => ({
  id: 'j',
  kind: 'train',
  status: 'completed',
  progress: 1,
  detail: {},
  result: null,
  error: null,
  started_at: Date.now() / 1000,
  finished_at: Date.now() / 1000 + 1,
  ...over,
});

function setup(jobs: JobInfo[] = []) {
  installBridge(
    licenseBridge(status({ state: 'active', usable: true })),
    undefined,
    projectBridge(),
    workBridge(fakeWork({ jobs: new Map(jobs.map((j) => [j.id, j])) })),
  );
}

beforeEach(() => {
  resetNotices();
});
afterEach(() => {
  removeBridge();
});

describe('BT-04.01.14 Notification Center', () => {
  it('tells the user when background jobs finish or fail, with a toast and an unread count', async () => {
    setup([
      finished({ id: 'a', kind: 'train' }),
      finished({ id: 'b', kind: 'backup', status: 'failed', error: { code: 'BT-ENG-2302', message: 'x' } }),
      finished({ id: 'old', kind: 'export', finished_at: 1000 }),
    ]);
    render(
      <>
        <JobsButton />
        <NotificationCenter license={null} />
      </>,
    );
    const bell = await screen.findByTestId('status-notices');
    await waitFor(() => expect(bell).toHaveTextContent('การแจ้งเตือน (2)'));
    expect(screen.getByTestId('notices-toast')).toBeInTheDocument();
    await userEvent.click(bell);
    const items = within(screen.getByTestId('notices-panel')).getAllByTestId('notices-item');
    const text = items.map((i) => i.textContent).join(' | ');
    expect(text).toContain('Train โมเดล เสร็จแล้ว');
    expect(text).toContain('ดูผลได้ที่หน้า Evaluation');
    expect(text).toContain('สำรองข้อมูล ไม่สำเร็จ');
    expect(text).toContain('พื้นที่ว่างในโฟลเดอร์ปลายทางไม่พอ');
    expect(text).not.toContain('Export'); // finished before the window opened
    expect(screen.queryByTestId('notices-toast')).toBeNull();
    expect(bell).toHaveTextContent(/^การแจ้งเตือน$/);
  });

  it('warns once per licence state that needs attention', async () => {
    setup();
    const grace = status({ state: 'grace', usable: true });
    const { rerender } = render(<NotificationCenter license={grace} />);
    await waitFor(() => expect(screen.getByTestId('status-notices')).toHaveTextContent('(1)'));
    rerender(<NotificationCenter license={{ ...grace }} />);
    rerender(<NotificationCenter license={status({ state: 'expired', usable: false, read_only: true })} />);
    await userEvent.click(screen.getByTestId('status-notices'));
    expect(screen.getAllByTestId('notices-item')).toHaveLength(2);
  });

  it('dismisses one, clears all, and caps the list', async () => {
    setup();
    render(<NotificationCenter license={null} />);
    act(() => {
      for (let i = 0; i < MAX_NOTICES + 10; i++) notify({ level: 'info', title: `n${String(i)}` });
    });
    await userEvent.click(screen.getByTestId('status-notices'));
    const items = screen.getAllByTestId('notices-item');
    expect(items).toHaveLength(MAX_NOTICES);
    expect(items[0]).toHaveTextContent(`n${String(MAX_NOTICES + 9)}`);
    await userEvent.click(within(items[0]!).getByTestId('notices-dismiss'));
    expect(screen.getAllByTestId('notices-item')).toHaveLength(MAX_NOTICES - 1);
    await userEvent.click(screen.getByTestId('notices-clear'));
    expect(screen.getByTestId('notices-empty')).toBeInTheDocument();
  });

  it('the same key is not added twice', () => {
    expect(notify({ level: 'info', title: 'a', key: 'k' })).not.toBeNull();
    expect(notify({ level: 'info', title: 'a', key: 'k' })).toBeNull();
  });
});
