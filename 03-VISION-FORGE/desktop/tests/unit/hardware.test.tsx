import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../renderer/src/i18n';
import { HardwareView, cudaText, hardwareReport } from '../../renderer/src/views/HardwareView';
import {
  SAMPLE_BENCHMARK,
  fakeWork,
  installBridge,
  removeBridge,
  sampleHardware,
  workBridge,
} from '../helpers/bridge';

/** BT-04.02 Hardware check page (sample hardware only). */
afterEach(() => {
  removeBridge();
  setLanguage('th');
});

describe('HardwareView', () => {
  it('shows the facts and the recommended settings', async () => {
    installBridge(undefined, undefined, undefined, workBridge(fakeWork()));
    render(<HardwareView />);
    expect(await screen.findByTestId('hw-cpu')).toHaveTextContent('Sample CPU 10-core');
    expect(screen.getByTestId('hw-vram')).toHaveTextContent('8.0 GB');
    expect(screen.getByTestId('hw-cuda')).toHaveTextContent('CUDA');
    expect(screen.getByTestId('hw-rec-batch')).toHaveTextContent('32');
    expect(screen.getByTestId('hw-rec-image')).toHaveTextContent('320');
    expect(screen.getByTestId('hw-rec-model')).toHaveTextContent('ResNet-18');
    expect(screen.queryByTestId('hw-warnings')).toBeNull();
  });

  it('falls back to the CPU and warns when memory is short', async () => {
    const hardware = sampleHardware({
      gpus: [],
      cuda: { state: 'no_gpu' },
      recommended: {
        device: 'cpu',
        cpu_fallback: true,
        fallback_reason: 'no_gpu',
        batch_size: 8,
        image_size: 224,
        architecture: 'mobilenet_v3_large',
        warnings: [{ code: 'low_ram', have: 4 * 1024 ** 3, need: 8 * 1024 ** 3 }],
      },
    });
    installBridge(undefined, undefined, undefined, workBridge(fakeWork({ hardware })));
    render(<HardwareView />);
    expect(await screen.findByTestId('hw-rec-device')).toHaveTextContent('CPU');
    expect(screen.getByTestId('hw-cuda')).toHaveTextContent('ไม่พบ GPU NVIDIA');
    expect(screen.getByTestId('hw-warnings')).toHaveTextContent('RAM 4.0 GB');
  });

  it('runs a benchmark, estimates training time and saves the report', async () => {
    const work = fakeWork();
    const bridge = installBridge(undefined, undefined, undefined, workBridge(work));
    render(<HardwareView />);
    fireEvent.click(await screen.findByTestId('hw-bench-run'));
    expect(await screen.findByTestId('hw-bench-result')).toHaveTextContent('200');
    expect(screen.getByTestId('hw-bench-fps')).toHaveTextContent('320px 120');
    expect(work.calls.find((c) => c.method === 'hardware.benchmark')?.params).toEqual({
      image_size: 320,
      batch_size: 32,
      architecture: 'resnet18',
    });
    fireEvent.click(screen.getByRole('button', { name: 'ประมาณเวลา' }));
    expect(await screen.findByTestId('hw-est-result')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('hw-save'));
    await waitFor(() => expect(bridge.app.saveHardwareReport).toHaveBeenCalled());
    const text = (bridge.app.saveHardwareReport as unknown as { mock: { calls: string[][] } }).mock
      .calls[0]![0]!;
    expect(text).toContain('Hardware Compatibility Report');
    expect(text).toContain('Training: 200 images/s at batch 16');
  });

  it('cannot benchmark without the AI engine', async () => {
    const hardware = sampleHardware({ engine: { available: false }, cuda: { state: 'engine_missing' } });
    installBridge(undefined, undefined, undefined, workBridge(fakeWork({ hardware })));
    render(<HardwareView />);
    expect(await screen.findByTestId('hw-bench-run')).toBeDisabled();
  });

  it('speaks English when selected', async () => {
    setLanguage('en');
    installBridge(undefined, undefined, undefined, workBridge(fakeWork()));
    render(<HardwareView />);
    await screen.findByTestId('hw-cpu');
    expect(screen.getByTestId('hardware-view').textContent).not.toMatch(/[฀-๿]/);
    expect(cudaText('driver_too_old')).toContain('update the NVIDIA driver');
  });
});

describe('hardwareReport', () => {
  it('has no estimate line without one and says nothing was sent', () => {
    const text = hardwareReport({ ...sampleHardware(), benchmark: SAMPLE_BENCHMARK }, null, new Date(0));
    expect(text).toContain('Created: 1970-01-01');
    expect(text).not.toContain('Estimated training time');
    expect(text).toContain('Nothing in this report was sent anywhere.');
  });
});
