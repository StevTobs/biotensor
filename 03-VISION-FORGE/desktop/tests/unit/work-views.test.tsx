import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LicenseStatus, TrainOptions, TrainingRun } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { DatasetView } from '../../renderer/src/views/DatasetView';
import { EvaluationView } from '../../renderer/src/views/EvaluationView';
import { ExportView } from '../../renderer/src/views/ExportView';
import { sanitizeWorkParams } from '../../electron/main/work-params';
import { FramePlayer, frameAt } from '../../renderer/src/views/ModelTests';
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

  it('sends Detection / Segmentation Projects to the Annotation page', async () => {
    setup(workBridge(fakeWork()));
    const { unmount } = render(<DatasetView project={openProject({ task: 'detection' })} />);
    expect(await screen.findByTestId('dataset-task-note')).toHaveTextContent('วาดกรอบรอบวัตถุ');
    expect(screen.getByTestId('dataset-go-annotation')).toHaveAttribute('href', '#/annotation');
    expect(screen.queryByText(/กำลังพัฒนา/)).toBeNull();
    unmount();
    render(<DatasetView project={openProject({ task: 'instance-segmentation' })} />);
    expect(await screen.findByTestId('dataset-task-note')).toHaveTextContent('Polygon');
  });

  it('opens the system picker through the bridge (no paths from the page)', async () => {
    const work = setup();
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    await userEvent.click(await screen.findByTestId('dataset-import-folder'));
    expect(work.importImages).toHaveBeenCalledWith('folder');
  });
});

describe('Dataset page: numbered pages and opening a picture (BT-04.03)', () => {
  // 1440 pictures = 12 pages of 120 (TEST DATA)
  const many = Array.from({ length: 1440 }, (_, i) => ({ id: i + 1, width: 64, height: 48, class_id: null }));

  beforeEach(() => {
    window.history.replaceState(null, '', '#/');
  });
  afterEach(() => {
    window.history.replaceState(null, '', '#/');
  });

  it('shows page numbers around the current page and jumps to one', async () => {
    const work = setup(workBridge(fakeWork({ classes: [], images: many })));
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    await screen.findAllByTestId('dataset-tile');
    const nav = screen.getByRole('navigation', { name: 'หน้า' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['ก่อนหน้า', '1', '2', '3', '12', 'ถัดไป']);
    expect(screen.getByTestId('dataset-page-1').getAttribute('aria-current')).toBe('page');
    await userEvent.click(screen.getByTestId('dataset-page-12'));
    await waitFor(() => {
      expect(
        work.state.calls.some(
          (c) => c.method === 'dataset.list' && (c.params as { offset?: number }).offset === 1320,
        ),
      ).toBe(true);
    });
    expect(screen.getByTestId('dataset-page-12').getAttribute('aria-current')).toBe('page');
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['ก่อนหน้า', '1', '10', '11', '12', 'ถัดไป']);
  });

  it('a double-click opens the picture in Annotation; a single click still only selects', async () => {
    setup(workBridge(fakeWork({ classes: [], images: many.slice(0, 3) })));
    render(<DatasetView project={openProject({ task: 'classification' })} />);
    const tiles = await screen.findAllByTestId('dataset-tile');
    await userEvent.click(tiles[1]!);
    expect(tiles[1]!.getAttribute('aria-selected')).toBe('true');
    expect(window.location.hash).toBe('#/');
    await userEvent.dblClick(tiles[1]!);
    expect(window.location.hash).toBe('#/annotation?image=2');
    expect(screen.getAllByTestId('dataset-open')[2]!.getAttribute('href')).toBe('#/annotation?image=3');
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
  it('shows a turning indicator and the progress while training runs', async () => {
    const work = setup(workBridge(fakeWork({ options: READY })));
    // a running training job, 42 % done (TEST DATA); the engine sends progress while it trains
    work.state.jobs.set('train-job', {
      id: 'train-job',
      kind: 'train',
      status: 'running',
      progress: 0.42,
      detail: { phase: 'train', epoch: 9, total_epochs: 20, eta_seconds: 60, epochs: [] },
      result: null,
      error: null,
    });
    render(<TrainingView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    await userEvent.click(await screen.findByTestId('training-start'));
    expect(await screen.findByTestId('training-spinner')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByText(/Epoch 9 \/ 20/)).toBeTruthy();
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

  it('shows the tested picture with the predicted Class on it', async () => {
    const fake = fakeWork({
      runs: [RUN],
      exports: [
        {
          name: 'm1',
          task: 'classification',
          architecture: 'mobilenet_v3_large',
          classes: ['cat', 'dog'],
          created_at: null,
        },
      ],
    });
    fake.jobs.set('predict-job', {
      id: 'predict-job',
      kind: 'predict',
      status: 'completed',
      progress: 1,
      detail: {},
      result: {
        predictions: [
          { class_id: 1, name: 'dog', score: 0.544 },
          { class_id: 0, name: 'cat', score: 0.456 },
        ],
      },
      error: null,
    });
    setup(workBridge(fake));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    await userEvent.click(await screen.findByRole('button', { name: 'ทดสอบกับรูปภาพ' }));
    const preview = await screen.findByTestId('export-preview');
    expect(preview.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png/);
    expect(await screen.findByTestId('export-preview-label')).toHaveTextContent(/dog\s*54\.4%/);
  });

  it('plays the tested part of a video with the Class of the moment on it', async () => {
    const fake = fakeWork({
      runs: [RUN],
      exports: [
        {
          name: 'm1',
          task: 'classification',
          architecture: 'mobilenet_v3_large',
          classes: ['cat', 'dog'],
          created_at: null,
        },
      ],
    });
    fake.jobs.set('video-job', {
      id: 'video-job',
      kind: 'predict_video',
      status: 'completed',
      progress: 1,
      detail: {},
      result: {
        video: 'pets.mp4',
        fps: 30,
        total_frames: 3000,
        threshold: 0.5,
        seconds: 20,
        counts: { cat: 1, dog: 1 },
        frames: [
          { frame: 0, time_s: 0, label: { class: 'cat', score: 0.91 } },
          { frame: 300, time_s: 10, label: { class: 'dog', score: 0.8 } },
        ],
      },
      error: null,
    });
    const work = setup(workBridge(fake));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    await userEvent.click(await screen.findByTestId('export-video-run'));
    await waitFor(() =>
      expect(work.predictVideo).toHaveBeenCalledWith('m1', { frames: 60, threshold: 0.5, seconds: 20 }),
    );
    const player = await screen.findByTestId('export-video-player');
    expect(player.querySelector('video')?.getAttribute('src')).toMatch(/^bt-video:\/\/clip\//);
    expect(await screen.findByTestId('export-video-label')).toHaveTextContent(/cat\s*91\.0%/);
    // no per-frame table any more: the result is shown on the video itself
    expect(screen.queryByText(/Time \(s\)|เวลา \(วินาที\)/)).toBeNull();
  });

  it('plays the tested frames with their boxes when the video cannot play in the app (AVI, MKV ...)', async () => {
    const job = '0f8e2c1a-1b2c-4d3e-8f90-123456789abc';
    render(
      <FramePlayer
        jobId={job}
        result={{
          video: 'line.avi',
          fps: 25,
          total_frames: 500,
          threshold: 0.5,
          counts: { bottle: 1 },
          frames: [
            {
              frame: 0,
              time_s: 0,
              index: 0,
              objects: [{ class: 'bottle', score: 0.87, box: [10, 20, 30, 40] }],
            },
            { frame: 250, time_s: 10, index: 1, objects: [] },
          ],
        }}
      />,
    );
    const img = (await screen.findByTestId('export-video-frames')).querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`bt-image://preview/${job}/0`);
    Object.defineProperty(img, 'naturalWidth', { value: 640 });
    Object.defineProperty(img, 'naturalHeight', { value: 480 });
    fireEvent.load(img);
    const box = await waitFor(() => {
      const g = document.querySelector('[data-mark="bottle"]');
      expect(g).not.toBeNull();
      return g as Element;
    });
    expect(box.querySelector('rect')?.getAttribute('x')).toBe('10');
    expect(box.textContent).toMatch(/bottle\s*87%/);
    expect(screen.getByTestId('export-video-position')).toHaveTextContent(/1\/2/);
    await userEvent.click(screen.getByRole('button', { name: /Next frame|เฟรมถัดไป/ }));
    expect(screen.getByTestId('export-video-position')).toHaveTextContent(/2\/2/);
    // the next picture has not loaded yet: the old boxes are not drawn on it
    expect(document.querySelector('[data-mark="bottle"]')).toBeNull();
    expect(screen.getByTestId('export-video-play')).toHaveTextContent(/Play|เล่น/);
  });

  it('frameAt picks the latest tested frame at the playhead', () => {
    const frames = [
      { frame: 0, time_s: 0, label: { class: 'a', score: 1 } },
      { frame: 30, time_s: 1, label: { class: 'b', score: 1 } },
      { frame: 60, time_s: 2, label: { class: 'c', score: 1 } },
    ];
    expect(frameAt(frames, 0)?.label?.class).toBe('a');
    expect(frameAt(frames, 1.5)?.label?.class).toBe('b');
    expect(frameAt(frames, 99)?.label?.class).toBe('c');
    expect(frameAt([], 1)).toBeNull();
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

describe('B-03 Vision Runtime package from the Export page', () => {
  const M1 = {
    name: 'm1',
    task: 'classification' as const,
    architecture: 'mobilenet_v3_large',
    classes: ['cat', 'dog'],
    created_at: null,
  };
  const WITH_ONNX = status({
    state: 'active',
    usable: true,
    features: { 'forge.task.classification': true, 'forge.export.native': true, 'forge.export.onnx': true },
  });

  it('creates the package and says where it is, that it opens in Vision Runtime and is not signed', async () => {
    const fake = fakeWork({ runs: [RUN], exports: [M1] });
    fake.jobs.set('package-job', {
      id: 'package-job',
      kind: 'package',
      status: 'completed',
      progress: 1,
      detail: {},
      result: { package: 'm1-onnx-fp32.btpkg', bytes: 22 * 1024 ** 2, consistency: null },
      error: null,
    });
    const work = setup(workBridge(fake));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(WITH_ONNX)} />);
    await userEvent.click(await screen.findByTestId('export-package-start'));
    expect(work.state.calls).toContainEqual({ method: 'export.package', params: { name: 'm1' } });
    const st = await screen.findByTestId('export-package-status');
    await waitFor(() => expect(st).toHaveTextContent('m1-onnx-fp32.btpkg'));
    expect(st).toHaveTextContent('Vision Runtime');
    expect(st).toHaveTextContent('ไม่ได้ลงลายเซ็น');
  });

  it('a conversion that does not reproduce the model is explained and nothing is claimed', async () => {
    const fake = fakeWork({ runs: [RUN], exports: [M1] });
    fake.jobs.set('package-job', {
      id: 'package-job',
      kind: 'package',
      status: 'failed',
      progress: 0.1,
      detail: {},
      result: null,
      error: { code: 'BT-ENG-2205', message: 'x', engine_code: 'BT-ENG-4106' },
    });
    setup(workBridge(fake));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(WITH_ONNX)} />);
    await userEvent.click(await screen.findByTestId('export-package-start'));
    expect(await screen.findByTestId('export-package-error')).toHaveTextContent('ไม่ตรงกับโมเดลเดิม');
    expect(screen.getByTestId('export-package-status')).not.toHaveTextContent('สร้างแล้ว');
  });

  it('is not offered without forge.export.onnx, and only an export name passes to the host', async () => {
    setup(workBridge(fakeWork({ runs: [RUN], exports: [M1] })));
    render(<ExportView project={openProject({ task: 'classification' })} license={ctx(ACTIVE)} />);
    await screen.findByTestId('export-list');
    expect(screen.queryByTestId('export-package-start')).toBeNull();
    expect(sanitizeWorkParams('export.package', { name: 'm1' })).toEqual({ name: 'm1' });
    expect(sanitizeWorkParams('export.package', { name: '../m1' })).toBeNull();
    expect(sanitizeWorkParams('export.package', { name: 'm1', signing_key: 'C:/k.pem' })).toBeNull();
  });
});
