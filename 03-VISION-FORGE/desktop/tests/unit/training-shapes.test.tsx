import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LicenseStatus, TrainOptions, TrainingRun } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { EvaluationView } from '../../renderer/src/views/EvaluationView';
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
} from '../helpers/bridge';

// BT-04.05 / BT-04.06 detection and segmentation training pages. All values are sample data.

function ctx(st: LicenseStatus): LicenseContextValue {
  return { status: st, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

const PRO = status({
  state: 'active',
  usable: true,
  features: {
    'forge.task.classification': true,
    'forge.task.detection': true,
    'forge.training.advanced_mode': true,
    'forge.export.native': true,
  },
});

const OPTIONS: TrainOptions = {
  available: true,
  device: 'cuda',
  gpu: 'Sample GPU',
  vram_bytes: 8 * 1024 ** 3,
  architectures: [
    { name: 'mobilenet_v3_large', task: 'classification', label: 'MobileNetV3', description: 'ตัวอย่าง' },
    {
      name: 'fasterrcnn_mobilenet_v3_large_fpn',
      task: 'detection',
      label: 'Faster R-CNN',
      description: 'ตัวอย่าง',
    },
    {
      name: 'maskrcnn_mobilenet_v3_large_fpn',
      task: 'instance-segmentation',
      label: 'Mask R-CNN',
      description: 'ตัวอย่าง',
    },
  ],
  default_architecture: 'mobilenet_v3_large',
  default_by_task: {
    classification: 'mobilenet_v3_large',
    detection: 'fasterrcnn_mobilenet_v3_large_fpn',
    'instance-segmentation': 'maskrcnn_mobilenet_v3_large_fpn',
  },
  pretrained: { mobilenet_v3_large: true },
  defaults: {
    architecture: 'mobilenet_v3_large',
    epochs: 20,
    batch_size: 32,
    learning_rate: 5e-4,
    image_size: 224,
    device: 'auto',
    pretrained: true,
    patience: 6,
    seed: 42,
  },
};

function run(over: Partial<TrainingRun>): TrainingRun {
  return {
    id: 1,
    architecture: 'fasterrcnn_mobilenet_v3_large_fpn',
    config: OPTIONS.defaults!,
    status: 'completed',
    error_code: null,
    started_at: '2026-12-14T10:00:00Z',
    ended_at: '2026-12-14T10:05:00Z',
    hardware: { device: 'cuda', gpu: 'Sample GPU' },
    model: { id: 1, name: 'model-1' },
    test_accuracy: null,
    test_map50: 0.72,
    ...over,
  };
}

function setup(work = workBridge()) {
  installBridge(licenseBridge(PRO), undefined, projectBridge(), work);
  return work;
}

afterEach(() => {
  removeBridge();
});

describe('Training page for detection projects', () => {
  it('offers only detection models and sends the shape defaults', async () => {
    const work = setup(workBridge(fakeWork({ options: OPTIONS })));
    render(<TrainingView project={openProject({ task: 'detection' })} license={ctx(PRO)} />);
    await screen.findByTestId('training-device');
    expect(screen.queryByText('MobileNetV3')).not.toBeInTheDocument();
    expect(screen.queryByText('Mask R-CNN')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('training-start'));
    await waitFor(() => expect(work.state.calls.some((c) => c.method === 'train.start')).toBe(true));
    const sent = work.state.calls.find((c) => c.method === 'train.start')?.params as Record<string, unknown>;
    expect(sent['architecture']).toBe('fasterrcnn_mobilenet_v3_large_fpn');
  });

  it('trains on a saved dataset version when one is chosen (B-04)', async () => {
    const version = {
      id: 3,
      name: 'v1',
      split_by: 'session' as const,
      seed: 42,
      created_at: '2026-12-24T01:00:00Z',
      sha256: 'b'.repeat(64),
      images: 9,
      runs: 0,
      split: { train: 7, val: 1, test: 1 },
    };
    const work = setup(workBridge(fakeWork({ options: OPTIONS, versions: [version] })));
    render(<TrainingView project={openProject({ task: 'detection' })} license={ctx(PRO)} />);
    const pick = await screen.findByTestId('training-version');
    expect(pick).toHaveTextContent('v1 (9 รูป)');
    await userEvent.click(screen.getByTestId('training-start'));
    await waitFor(() => expect(work.state.calls.some((c) => c.method === 'train.start')).toBe(true));
    expect(work.state.calls.find((c) => c.method === 'train.start')?.params).not.toHaveProperty('version_id');
    work.state.calls.length = 0;
    await userEvent.selectOptions(pick, '3');
    await userEvent.click(screen.getByTestId('training-start'));
    await waitFor(() => expect(work.state.calls.some((c) => c.method === 'train.start')).toBe(true));
    expect(work.state.calls.find((c) => c.method === 'train.start')?.params).toMatchObject({ version_id: 3 });
  });

  it('sends the optimizer and augmentation chosen in Advanced Mode', async () => {
    const work = setup(workBridge(fakeWork({ options: OPTIONS })));
    render(<TrainingView project={openProject({ task: 'detection' })} license={ctx(PRO)} />);
    await userEvent.click(await screen.findByText('Advanced Mode'));
    await waitFor(() => expect(screen.getByText('Advanced Mode').closest('details')).toHaveAttribute('open'));
    await userEvent.selectOptions(screen.getByTestId('training-optimizer'), 'sgd');
    const augment = screen.getByTestId('training-augment');
    const boxes = within(augment).getAllByRole('checkbox');
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    await userEvent.click(boxes[0]!);
    await userEvent.click(screen.getByTestId('training-start'));
    await waitFor(() => expect(work.state.calls.some((c) => c.method === 'train.start')).toBe(true));
    const sent = work.state.calls.find((c) => c.method === 'train.start')?.params as Record<string, unknown>;
    expect(sent['optimizer']).toBe('sgd');
    expect(sent['augment']).toBeTypeOf('object');
  });

  it('lists a stopped run and resumes it', async () => {
    const work = setup(
      workBridge(
        fakeWork({
          options: OPTIONS,
          runs: [run({ id: 7, status: 'interrupted', resumable: true, model: null })],
        }),
      ),
    );
    render(<TrainingView project={openProject({ task: 'detection' })} license={ctx(PRO)} />);
    const list = await screen.findByTestId('training-resumable');
    expect(list).toHaveTextContent('7');
    await userEvent.click(screen.getByTestId('training-resume-7'));
    await waitFor(() =>
      expect(work.state.calls.find((c) => c.method === 'train.resume')?.params).toEqual({ run_id: 7 }),
    );
  });

  it('does not offer resume for a read-only project', async () => {
    setup(
      workBridge(
        fakeWork({
          options: OPTIONS,
          runs: [run({ id: 7, status: 'cancelled', resumable: true, model: null })],
        }),
      ),
    );
    render(<TrainingView project={openProject({ task: 'detection', read_only: true })} license={ctx(PRO)} />);
    expect(await screen.findByTestId('training-resume-7')).toBeDisabled();
  });
});

describe('Evaluation page for detection runs', () => {
  it('shows mAP, PR curve, best threshold and pictures with mistakes', async () => {
    setup(
      workBridge(
        fakeWork({
          runs: [run({})],
          runDetail: {
            run_id: 1,
            epochs: [{ epoch: 1, train_loss: 1.2, val_map50: 0.5 }],
            classes: [{ id: 1, name: 'กล่องตัวอย่าง' }],
            split: { train: 8, val: 2, test: 2 },
            evaluation: {
              task: 'detection',
              images: 2,
              objects: 4,
              map50: 0.72,
              map: 0.41,
              precision: 0.75,
              recall: 0.6,
              f1: 0.67,
              mean_iou: 0.7,
              iou_kind: 'box',
              score_threshold: 0.5,
              per_class: [
                {
                  ap50: 0.72,
                  ap: 0.41,
                  precision: 0.75,
                  recall: 0.6,
                  f1: 0.67,
                  support: 4,
                  tp: 3,
                  fp: 1,
                  fn: 1,
                },
              ],
              curves: {
                pr: [
                  [0, 1],
                  [0.5, 0.8],
                  [1, 0.4],
                ],
                f1_confidence: [
                  [0.1, 0.4],
                  [0.5, 0.67],
                  [0.9, 0.3],
                ],
              },
              errors: [{ index: 0, image_id: 11, fp: 1, fn: 1 }],
            },
          },
        }),
      ),
    );
    render(<EvaluationView project={openProject({ task: 'detection' })} />);
    const kpis = await screen.findByTestId('evaluation-kpis');
    expect(kpis).toHaveTextContent('72');
    expect(screen.getByTestId('evaluation-per-class')).toHaveTextContent('กล่องตัวอย่าง');
    expect(screen.getByTestId('evaluation-curves')).toBeInTheDocument();
    expect(screen.getByTestId('evaluation-best-threshold')).toHaveTextContent('0.5');
    expect(screen.getByTestId('evaluation-errors')).toBeInTheDocument();
    expect(screen.queryByTestId('evaluation-confusion')).not.toBeInTheDocument();
  });
});
