import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobInfo, LicenseStatus, TrainOptions, WeightsStatus } from '../../shared/ipc';
import { sanitizeWorkParams } from '../../electron/main/work-params';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { TrainingView } from '../../renderer/src/views/TrainingView';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  openProject,
  projectBridge,
  removeBridge,
  status,
  workBridge,
  type FakeWork,
} from '../helpers/bridge';

// B-14 pretrained weights recovery on the Training page. File names, sizes and states are sample data.

const PRO = status({
  state: 'active',
  usable: true,
  features: { 'forge.task.classification': true, 'forge.task.detection': true },
});
const ctx = (st: LicenseStatus): LicenseContextValue => ({
  status: st,
  engineError: null,
  loading: false,
  refresh: async () => null,
  apply: () => undefined,
});

const options = (pretrained: boolean): TrainOptions => ({
  available: true,
  device: 'cpu',
  architectures: [
    {
      name: 'fasterrcnn_mobilenet_v3_large_fpn',
      task: 'detection',
      label: 'Faster R-CNN',
      description: 'ตัวอย่าง',
    },
  ],
  default_architecture: 'fasterrcnn_mobilenet_v3_large_fpn',
  default_by_task: { detection: 'fasterrcnn_mobilenet_v3_large_fpn' },
  pretrained: { fasterrcnn_mobilenet_v3_large_fpn: pretrained },
  defaults: {
    architecture: 'fasterrcnn_mobilenet_v3_large_fpn',
    epochs: 20,
    batch_size: 4,
    learning_rate: 5e-4,
    image_size: 512,
    device: 'auto',
    pretrained: true,
    patience: 6,
    seed: 42,
  },
});

const MISSING: WeightsStatus = {
  can_repair: true,
  repairing: false,
  files: [
    {
      key: 'mobilenet_v3_large',
      file: 'mobilenet_v3_large-5c1a4163.pth',
      bytes: 22_132_113,
      host: 'download.pytorch.org',
      state: 'missing',
    },
    {
      key: 'resnet18',
      file: 'resnet18-f37072fd.pth',
      bytes: 46_830_571,
      host: 'download.pytorch.org',
      state: 'ok',
    },
  ],
};

function weightsJob(over: Partial<JobInfo>): JobInfo {
  return {
    id: 'weights-job',
    kind: 'weights',
    status: 'completed',
    progress: 1,
    result: { fetched: ['mobilenet_v3_large'] },
    error: null,
    ...over,
  } as JobInfo;
}

function setup(over: Partial<FakeWork>) {
  const work = workBridge(fakeWork(over));
  installBridge(licenseBridge(PRO), undefined, projectBridge(), work);
  render(<TrainingView project={openProject({ task: 'detection' })} license={ctx(PRO)} />);
  return work;
}

afterEach(() => {
  removeBridge();
});

describe('B-14 pretrained weights recovery', () => {
  it('says which file is missing, its size and source, and downloads only when asked', async () => {
    const work = setup({ options: options(false), weights: MISSING });
    const card = await screen.findByTestId('weights-recovery');
    expect(screen.getByTestId('weights-files')).toHaveTextContent('mobilenet_v3_large-5c1a4163.pth');
    expect(screen.getByTestId('weights-files')).toHaveTextContent('21 MB');
    expect(screen.getByTestId('weights-files')).toHaveTextContent('ไม่มีไฟล์');
    expect(screen.getByTestId('weights-files')).not.toHaveTextContent('resnet18'); // fine files are not listed
    expect(card).toHaveTextContent('download.pytorch.org');
    expect(card).toHaveTextContent('SHA-256');
    // nothing is downloaded by just opening the page
    expect(work.state.calls.some((c) => c.method === 'ai.repairWeights')).toBe(false);

    work.state.jobs.set('weights-job', weightsJob({}));
    work.state.options = options(true);
    work.state.weights = { ...MISSING, files: MISSING.files.map((f) => ({ ...f, state: 'ok' as const })) };
    const before = work.state.calls.filter((c) => c.method === 'train.options').length;
    await userEvent.click(screen.getByTestId('weights-repair'));
    expect(work.state.calls.filter((c) => c.method === 'ai.repairWeights')).toHaveLength(1);
    expect(await screen.findByTestId('weights-repaired')).toHaveTextContent('SHA-256 ผ่าน');
    // the model list is read again, so the "No pretrained weights" badge goes away
    await waitFor(() =>
      expect(work.state.calls.filter((c) => c.method === 'train.options').length).toBeGreaterThan(before),
    );
  });

  it('a failed download says so and leaves the button to try again', async () => {
    const work = setup({ options: options(false), weights: MISSING });
    work.state.jobs.set(
      'weights-job',
      weightsJob({
        status: 'failed',
        result: null,
        error: { code: 'BT-ENG-2403', message: 'download failed', reason: 'network' },
      }),
    );
    await userEvent.click(await screen.findByTestId('weights-repair'));
    expect(await screen.findByTestId('weights-error')).toHaveTextContent('ตรวจการเชื่อมต่ออินเทอร์เน็ต');
    expect(screen.getByTestId('weights-repair')).toBeEnabled();
    expect(screen.queryByTestId('weights-repaired')).toBeNull();
  });

  it('a build without the pinned list explains what to do instead of offering a download', async () => {
    setup({
      options: options(false),
      weights: { can_repair: false, reason: 'no_manifest', repairing: false, files: [] },
    });
    expect(await screen.findByTestId('weights-cannot-repair')).toHaveTextContent('ติดตั้ง AI Engine ใหม่');
    expect(screen.queryByTestId('weights-repair')).toBeNull();
  });

  it('cannot download: lists the files and gives the manual way', async () => {
    setup({
      options: options(false),
      weights: { ...MISSING, can_repair: false, reason: 'manifest_unreadable' },
    });
    expect(await screen.findByTestId('weights-cannot-repair')).toHaveTextContent('ติดตั้ง AI Engine ใหม่');
    expect(screen.queryByTestId('weights-repair')).toBeNull();
  });

  it('after the engine refused a damaged file, the check includes the SHA-256', async () => {
    const work = setup({
      options: options(true), // the size is right, so the model list cannot tell
      weights: {
        ...MISSING,
        verified: true,
        files: [{ ...MISSING.files[0]!, state: 'corrupt' }],
      },
    });
    work.state.jobs.set('train-job', {
      id: 'train-job',
      kind: 'train',
      status: 'failed',
      progress: 0,
      result: null,
      error: { code: 'BT-ENG-3005', message: 'checksum' },
    } as JobInfo);
    await userEvent.click(await screen.findByTestId('training-start'));
    expect(await screen.findByTestId('weights-files')).toHaveTextContent('ไฟล์เสีย');
    expect(
      work.state.calls.find(
        (c) => c.method === 'ai.weights' && (c.params as { verify?: boolean }).verify === true,
      ),
    ).toBeDefined();
  });

  it('nothing is shown when every model has its weights', async () => {
    setup({ options: options(true), weights: { ...MISSING, files: [{ ...MISSING.files[1]! }] } });
    await screen.findByTestId('training-device');
    expect(screen.queryByTestId('weights-recovery')).toBeNull();
  });

  it('the renderer cannot choose what is downloaded or from where', () => {
    expect(sanitizeWorkParams('ai.repairWeights', {})).toEqual({});
    expect(sanitizeWorkParams('ai.repairWeights', { url: 'https://example.com/x.pth' })).toBeNull();
    expect(sanitizeWorkParams('ai.repairWeights', { offline_pack: 'C:/x' })).toBeNull();
    expect(sanitizeWorkParams('ai.weights', {})).toEqual({});
    expect(sanitizeWorkParams('ai.weights', { verify: true })).toEqual({ verify: true });
    expect(sanitizeWorkParams('ai.weights', { verify: 'yes' })).toBeNull();
  });
});
