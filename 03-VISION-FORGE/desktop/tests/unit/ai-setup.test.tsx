import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiStatus, JobInfo } from '../../shared/ipc';
import { sanitizeWorkParams } from '../../electron/main/work-params';
import { AiEngineSetup } from '../../renderer/src/views/AiEngineSetup';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  projectBridge,
  removeBridge,
  status,
  workBridge,
} from '../helpers/bridge';

const AI = (over: Partial<AiStatus>): AiStatus => ({
  can_install: true,
  installed: false,
  installing: false,
  gpu: true,
  ...over,
});

const aiJob = (over: Partial<JobInfo>): JobInfo => ({
  id: 'ai-job',
  kind: 'ai_install',
  status: 'running',
  progress: 0.3,
  detail: { step: 'torch', downloaded_bytes: 300 * 1024 ** 2 },
  result: null,
  error: null,
  ...over,
});

function setup(ai: AiStatus, jobs: JobInfo[] = []) {
  const work = workBridge(fakeWork({ ai, jobs: new Map(jobs.map((j) => [j.id, j])) }));
  installBridge(licenseBridge(status({ state: 'active', usable: true })), undefined, projectBridge(), work);
  return work;
}

afterEach(() => {
  removeBridge();
});

describe('BT-06.03.03 AI engine install from Home', () => {
  it('offers the install with the size for an NVIDIA GPU, then shows progress and the step', async () => {
    const work = setup(AI({}), [aiJob({})]);
    render(<AiEngineSetup />);
    expect(await screen.findByTestId('ai-missing')).toHaveTextContent('พบ GPU NVIDIA');
    await userEvent.click(screen.getByTestId('ai-install'));
    expect(await screen.findByTestId('ai-installing')).toHaveTextContent('ดาวน์โหลด PyTorch');
    expect(screen.getByTestId('ai-installing')).toHaveTextContent('30%');
    expect(screen.getByTestId('ai-installing')).toHaveTextContent('ดาวน์โหลดแล้ว 300 MB');
    await userEvent.click(screen.getByTestId('ai-cancel'));
    expect(work.state.calls).toContainEqual({ method: 'job.cancel', params: { id: 'ai-job' } });
  });

  it('without a GPU it installs the CPU build', async () => {
    setup(AI({ gpu: false }));
    render(<AiEngineSetup />);
    expect(await screen.findByTestId('ai-missing')).toHaveTextContent('แบบ CPU');
  });

  it('a failed install explains why', async () => {
    setup(AI({}), [
      aiJob({ status: 'failed', error: { code: 'BT-ENG-2403', message: 'x', reason: 'network' } }),
    ]);
    render(<AiEngineSetup />);
    await userEvent.click(await screen.findByTestId('ai-install'));
    expect(await screen.findByTestId('ai-error')).toHaveTextContent('ตรวจการเชื่อมต่ออินเทอร์เน็ต');
  });

  it('installed, development build, and an install already running are shown as such', async () => {
    setup(AI({ installed: true }));
    const { unmount } = render(<AiEngineSetup />);
    expect(await screen.findByTestId('ai-installed')).toHaveTextContent('รองรับ GPU NVIDIA');
    unmount();
    removeBridge();
    setup(AI({ can_install: false }));
    const second = render(<AiEngineSetup />);
    expect(await screen.findByTestId('ai-dev')).toBeInTheDocument();
    second.unmount();
    removeBridge();
    setup(AI({ installing: true }), [aiJob({ detail: { step: 'weights' } })]);
    render(<AiEngineSetup />);
    await waitFor(() => expect(screen.getByTestId('ai-installing')).toHaveTextContent('น้ำหนักโมเดล'));
  });

  it('ai.install accepts only a known variant', () => {
    expect(sanitizeWorkParams('ai.install', {})).toEqual({});
    expect(sanitizeWorkParams('ai.install', { variant: 'cpu' })).toEqual({ variant: 'cpu' });
    expect(sanitizeWorkParams('ai.install', { variant: 'rocm' })).toBeNull();
    expect(sanitizeWorkParams('ai.install', { path: 'C:/x' })).toBeNull();
    expect(sanitizeWorkParams('ai.status', { x: 1 })).toBeNull();
  });
});
