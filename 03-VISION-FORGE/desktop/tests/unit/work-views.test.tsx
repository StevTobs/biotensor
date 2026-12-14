import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LicenseStatus, TrainOptions, TrainingRun } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { DatasetView } from '../../renderer/src/views/DatasetView';
import { EvaluationView } from '../../renderer/src/views/EvaluationView';
import { ExportView } from '../../renderer/src/views/ExportView';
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

function ctx(st: LicenseStatus): LicenseContextValue {
  return { status: st, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

const ACTIVE = status({
  state: 'active',
  usable: true,
  features: { 'forge.task.classification': true, 'forge.export.native': true },
});

const READY: TrainOptions = {
  available: true,
  device: 'cuda',
  gpu: 'Sample GPU',
  vram_bytes: 8 * 1024 ** 3,
  architectures: [
    { name: 'mobilenet_v3_large', task: 'classification', label: 'MobileNetV3', description: 'ตัวอย่าง' },
  ],
  default_architecture: 'mobilenet_v3_large',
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

const RUN: TrainingRun = {
  id: 1,
  architecture: 'mobilenet_v3_large',
  config: READY.defaults!,
  status: 'completed',
  error_code: null,
  started_at: '2026-12-14T10:00:00Z',
  ended_at: '2026-12-14T10:05:00Z',
  hardware: { device: 'cuda', gpu: 'Sample GPU' },
  model: { id: 1, name: 'model-1' },
  test_accuracy: 0.9,
};

function setup(work = workBridge()) {
  installBridge(licenseBridge(ACTIVE), undefined, projectBridge(), work);
  return work;
}

afterEach(() => {
  removeBridge();
});

describe('Dataset page', () => {
  it('shows the empty state and adds a class', async () => {
    const work = setup();
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    expect(await screen.findByTestId('dataset-empty')).toBeInTheDocument();
    await userEvent.type(screen.getByTestId('dataset-new-class'), 'ดี');
    await userEvent.click(screen.getByTestId('dataset-add-class'));
    await waitFor(() => expect(work.state.classes.map((c) => c.name)).toEqual(['ดี']));
    expect(within(screen.getByTestId('dataset-classes')).getByText('ดี')).toBeInTheDocument();
  });

  it('labels the selected pictures with a number key', async () => {
    const work = setup(
      workBridge(
        fakeWork({
          classes: [{ id: 5, name: 'ดี', color: '#39E6B0' }],
          images: [
            { id: 1, width: 64, height: 48, class_id: null },
            { id: 2, width: 64, height: 48, class_id: null },
          ],
        }),
      ),
    );
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    const tiles = await screen.findAllByTestId('dataset-tile');
    expect(tiles).toHaveLength(2);
    await userEvent.click(tiles[0]!);
    await userEvent.keyboard('1');
    await waitFor(() => expect(work.state.images.find((i) => i.id === 1)?.class_id).toBe(5));
    expect(work.state.images.find((i) => i.id === 2)?.class_id).toBeNull();
  });

  it('clears the selection when labelled pictures leave a filtered view', async () => {
    setup(
      workBridge(
        fakeWork({
          classes: [{ id: 5, name: 'ดี', color: '#39E6B0' }],
          images: [{ id: 1, width: 64, height: 48, class_id: null }],
        }),
      ),
    );
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    await userEvent.click(await screen.findByRole('button', { name: /ยังไม่ติดป้าย/ }));
    await userEvent.click((await screen.findAllByTestId('dataset-tile'))[0]!);
    expect(screen.getByTestId('dataset-selection')).toBeInTheDocument();
    await userEvent.keyboard('1');
    await waitFor(() => expect(screen.queryByTestId('dataset-selection')).toBeNull());
  });

  it('undo and redo follow Ctrl+Z / Ctrl+Y and the buttons (BT-04.01.12)', async () => {
    const work = setup(
      workBridge(
        fakeWork({
          undoLabel: 'ติดป้าย 1 รูป',
          images: [{ id: 1, width: 64, height: 48, class_id: null }],
        }),
      ),
    );
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    const undo = await screen.findByTestId('dataset-undo');
    await waitFor(() => expect(undo).toBeEnabled());
    expect(undo).toHaveAttribute('title', expect.stringContaining('ติดป้าย 1 รูป'));
    await userEvent.click((await screen.findAllByTestId('dataset-tile'))[0]!);
    await userEvent.keyboard('{Control>}z{/Control}');
    await userEvent.keyboard('{Control>}y{/Control}');
    await userEvent.click(undo);
    const methods = work.state.calls.map((c) => c.method);
    expect(methods.filter((m) => m === 'history.undo')).toHaveLength(2);
    expect(methods.filter((m) => m === 'history.redo')).toHaveLength(1);
  });

  it('undo is disabled for a read-only project', async () => {
    setup(workBridge(fakeWork({ undoLabel: 'x' })));
    render(<DatasetView project={openProject({ task: 'classification', read_only: true })} />);
    expect(await screen.findByTestId('dataset-undo')).toBeDisabled();
  });

  it('opens the system picker through the bridge (no paths from the page)', async () => {
    const work = setup();
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    await userEvent.click(await screen.findByTestId('dataset-import-folder'));
    expect(work.importImages).toHaveBeenCalledWith('folder');
  });
});

describe('Training page', () => {
  it('says when the AI engine is not installed', async () => {
    setup();
    render(<TrainingView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    expect(await screen.findByTestId('training-unavailable')).toHaveTextContent('ยังไม่ได้ติดตั้ง');
  });

  it('shows the device and explains a dataset that is not ready', async () => {
    const work = setup(
      workBridge(
        fakeWork({
          options: READY,
          fail: {
            'train.start': {
              code: 'BT-ENG-2202',
              message: 'x',
              reason: 'per_class',
              classes: ['dog'],
            },
          },
        }),
      ),
    );
    render(<TrainingView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    expect(await screen.findByTestId('training-device')).toHaveTextContent('Sample GPU');
    await userEvent.click(screen.getByTestId('training-start'));
    expect(await screen.findByTestId('training-error')).toHaveTextContent('dog');
    const sent = work.state.calls.find((c) => c.method === 'train.start')?.params as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(['architecture', 'epochs']);
  });
});

describe('Evaluation and export pages', () => {
  it('evaluation says there is nothing to show before a run', async () => {
    setup();
    render(<EvaluationView />);
    expect(await screen.findByTestId('evaluation-empty')).toBeInTheDocument();
  });

  it('exports a trained model', async () => {
    const work = setup(workBridge(fakeWork({ runs: [RUN] })));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    await userEvent.click(await screen.findByTestId('export-run'));
    await waitFor(() => expect(work.state.calls.some((c) => c.method === 'export.run')).toBe(true));
  });

  it('does not offer export without the export feature', async () => {
    const noExport = status({
      state: 'active',
      usable: true,
      features: { 'forge.task.classification': true },
    });
    setup(workBridge(fakeWork({ runs: [RUN] })));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(noExport)} />);
    await screen.findByTestId('export-models');
    const btn = screen.queryByTestId('export-run');
    if (btn) expect(btn).toBeDisabled();
  });
});
