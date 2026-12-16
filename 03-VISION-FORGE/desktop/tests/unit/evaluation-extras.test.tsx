import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExportInfo, TrainingRun } from '../../shared/ipc';
import {
  checkOverfitting,
  CompareRuns,
  ModelVersions,
  OverfitWarning,
  ReportButton,
} from '../../renderer/src/views/EvaluationExtras';
import { CameraTest, SpeedTest } from '../../renderer/src/views/ModelTests';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  projectBridge,
  removeBridge,
  status,
  workBridge,
} from '../helpers/bridge';

// BT-04.06.09 / .12 / .13 / .14 / .15 / .16 — all values are sample data.

function run(id: number, metrics: Record<string, number>, version: number): TrainingRun {
  return {
    id,
    architecture: 'fasterrcnn_mobilenet_v3_large_fpn',
    config: { epochs: 20, image_size: 512 } as TrainingRun['config'],
    status: 'completed',
    error_code: null,
    started_at: '2026-12-14T10:00:00Z',
    ended_at: '2026-12-14T10:05:00Z',
    hardware: null,
    model: { id: id * 10, name: `model-${String(id)}`, version, sha256: 'abc123def456', created_at: null },
    dataset_version: { id: 1, name: 'v1-ตัวอย่าง' },
    test_metrics: metrics,
    test_map50: metrics['map50'] ?? null,
    test_accuracy: null,
  };
}

afterEach(() => {
  removeBridge();
});

describe('overfitting check', () => {
  it('flags validation falling after its best epoch while training loss keeps falling', () => {
    const epochs = [1, 2, 3, 4, 5, 6].map((e) => ({
      epoch: e,
      train_loss: 1 / e,
      val_map50: [0.3, 0.6, 0.7, 0.62, 0.6, 0.58][e - 1] ?? 0,
    }));
    const c = checkOverfitting(epochs);
    expect(c.overfitting).toBe(true);
    expect(c.bestEpoch).toBe(3);
    expect(c.drop).toBeCloseTo(0.12);
  });

  it('flags a large train / validation accuracy gap', () => {
    const c = checkOverfitting([
      { epoch: 1, train_loss: 0.5, train_accuracy: 0.8, val_accuracy: 0.7 },
      { epoch: 2, train_loss: 0.2, train_accuracy: 0.99, val_accuracy: 0.75 },
    ]);
    expect(c.overfitting).toBe(true);
    expect(c.gap).toBeCloseTo(0.24);
  });

  it('does not flag steady improvement or a short dip', () => {
    expect(
      checkOverfitting(
        [1, 2, 3, 4].map((e) => ({
          epoch: e,
          train_loss: 1 / e,
          val_accuracy: 0.5 + e / 10,
          train_accuracy: 0.55 + e / 10,
        })),
      ).overfitting,
    ).toBe(false);
    expect(
      checkOverfitting([
        { epoch: 1, train_loss: 1, val_map50: 0.5 },
        { epoch: 2, train_loss: 0.5, val_map50: 0.7 },
        { epoch: 3, train_loss: 0.4, val_map50: 0.6 },
      ]).overfitting,
    ).toBe(false);
    expect(checkOverfitting([]).overfitting).toBe(false);
  });

  it('shows the warning only when overfitting', () => {
    const { rerender } = render(<OverfitWarning epochs={[{ epoch: 1, train_loss: 1, val_accuracy: 0.5 }]} />);
    expect(screen.queryByTestId('evaluation-overfitting')).not.toBeInTheDocument();
    rerender(
      <OverfitWarning
        epochs={[
          { epoch: 1, train_loss: 0.5, train_accuracy: 0.8, val_accuracy: 0.7 },
          { epoch: 2, train_loss: 0.2, train_accuracy: 0.99, val_accuracy: 0.7 },
        ]}
      />,
    );
    expect(screen.getByTestId('evaluation-overfitting')).toHaveTextContent('Overfitting');
  });
});

describe('compare and versions', () => {
  const runs = [run(2, { map50: 0.8, map: 0.5 }, 2), run(1, { map50: 0.6, map: 0.55 }, 1)];

  it('compares two runs side by side and marks the best value', () => {
    render(<CompareRuns runs={runs} allowed detection />);
    const table = screen.getByTestId('compare-table');
    expect(table).toHaveTextContent('80.0%');
    expect(table).toHaveTextContent('60.0%');
    expect(table.querySelectorAll('.compare__best').length).toBe(2);
  });

  it('is locked without the compare feature', () => {
    render(<CompareRuns runs={runs} allowed={false} detection />);
    expect(screen.getByTestId('compare-locked')).toBeInTheDocument();
  });

  it('lists model versions newest first with their hash', () => {
    render(<ModelVersions runs={[...runs].reverse()} detection />);
    const rows = screen.getByTestId('model-versions').querySelectorAll('tbody tr');
    expect(rows[0]).toHaveTextContent('v2');
    expect(rows[0]).toHaveTextContent('abc123def456');
  });
});

describe('report, speed and camera', () => {
  it('saves the PDF report through the bridge', async () => {
    installBridge(
      licenseBridge(status({ state: 'active', usable: true })),
      undefined,
      projectBridge(),
      workBridge(),
    );
    render(<ReportButton runId={3} allowed />);
    await userEvent.click(screen.getByTestId('evaluation-pdf'));
    expect(await screen.findByTestId('evaluation-pdf-note')).toHaveTextContent('evaluation-run-1.pdf');
    expect(window.forge?.work.reportPdf).toHaveBeenCalledWith(3);
  });

  it('measures inference speed', async () => {
    const work = workBridge(fakeWork());
    installBridge(licenseBridge(status({ state: 'active', usable: true })), undefined, projectBridge(), work);
    const info: ExportInfo = {
      name: 'm-1',
      task: 'detection',
      architecture: 'x',
      classes: [],
      created_at: null,
    };
    render(<SpeedTest info={info} onDone={() => undefined} />);
    await userEvent.click(screen.getByTestId('export-speed-run'));
    expect(await screen.findByTestId('export-speed-result')).toHaveTextContent('12.5');
    expect(work.state.calls.find((c) => c.method === 'export.speed')?.params).toEqual({
      name: 'm-1',
      device: 'auto',
    });
  });

  it('camera unplugged while testing stops the preview with a clear message (BT-06.02.19)', async () => {
    const user = userEvent.setup();
    const track = Object.assign(new EventTarget(), {
      readyState: 'live',
      stop() {
        this.readyState = 'ended';
      },
    });
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(stream) },
    });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    try {
      render(<CameraTest exports={[{ name: 'model-1' } as ExportInfo]} allowed />);
      await user.click(await screen.findByTestId('camera-start'));
      await waitFor(() => expect(screen.getByTestId('camera-stop')).toBeInTheDocument());
      track.readyState = 'ended';
      track.dispatchEvent(new Event('ended'));
      await waitFor(() =>
        expect(screen.getByTestId('camera-error')).toHaveTextContent(/disconnected|กล้องหลุด/),
      );
      expect(screen.queryByTestId('camera-stop')).not.toBeInTheDocument();
      expect(screen.getByTestId('camera-start')).toBeInTheDocument();
    } finally {
      HTMLMediaElement.prototype.play = play;
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('camera test is locked without the live camera feature', async () => {
    render(<CameraTest exports={[]} allowed={false} />);
    expect(screen.getByTestId('camera-locked')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('camera-start')).not.toBeInTheDocument());
  });
});
