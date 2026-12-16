import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action, Hello, InferResult, ModelInfo, RuntimeBridge, RuntimeEvent } from '../../shared/ipc';
import { App } from '../../renderer/src/App';
import { colorFor, decodeRle, summarize, visible } from '../../renderer/src/overlay';

const licence = {
  edition: 'free' as const,
  configured: true,
  state: 'not_activated',
  expires_at: null,
  free_requires_activation: false,
  entitlements: {},
};
const hello: Hello = {
  version: '0.1.0',
  onnxruntime: '1.32.0',
  gpu_build: false,
  gpu_pack_active: false,
  licence,
  model: null,
};
const model: ModelInfo = {
  model_id: 'm1',
  name: 'Bottle cap check (TEST)',
  version: '1.0.0',
  task: 'detection',
  classes: ['ok', 'defect'],
  format: 'onnx',
  precision: 'fp32',
  backend: 'onnx/cpu',
  signature: 'unsigned',
  device: 'auto',
  default_threshold: 0.5,
  class_colors: {},
  package: 'caps.btpkg',
};
const result: InferResult = {
  image_name: 'a.png',
  time: 't',
  image: { w: 100, h: 80 },
  results: [
    { class_id: 1, class_name: 'defect', score: 0.9, box: [1, 2, 10, 10] },
    { class_id: 0, class_name: 'ok', score: 0.3, box: [20, 20, 10, 10] },
  ],
  timing_ms: { preprocess: 1, inference: 5, postprocess: 1, total: 7 },
};
const frame = { w: 100, h: 80, jpeg: '/9j/' };

let listeners: ((e: RuntimeEvent) => void)[] = [];
let rt: RuntimeBridge & { call: ReturnType<typeof vi.fn>; action: ReturnType<typeof vi.fn> };

beforeEach(() => {
  listeners = [];
  rt = {
    call: vi.fn(async (method: string) => {
      if (method === 'hello') return { ok: true, value: hello };
      if (method === 'gpu.status')
        return {
          ok: true,
          value: {
            nvidia_driver: true,
            installed: false,
            version: null,
            can_install: true,
            active: false,
            providers: [],
          },
        };
      return { ok: true, value: {} };
    }),
    action: vi.fn(async (a: Action) => {
      if (a.type === 'openModel') return { ok: true, value: model };
      if (a.type === 'inferImage') return { ok: true, value: { frame, result } };
      if (a.type === 'startRtsp') return { ok: true, value: { stream_id: 's1' } };
      if (a.type === 'exportResults') return { ok: true, value: { items: 1, results: 1, file: 'r.csv' } };
      return { ok: false, cancelled: true };
    }),
    onEvent: (l) => {
      listeners.push(l);
      return () => {
        listeners = listeners.filter((x) => x !== l);
      };
    },
  } as typeof rt;
  (window as unknown as { runtime: RuntimeBridge }).runtime = rt;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never;
});

afterEach(() => {
  delete (window as unknown as { runtime?: RuntimeBridge }).runtime;
});

const emit = (e: RuntimeEvent): void => {
  act(() => {
    for (const l of listeners) l(e);
  });
};

describe('overlay helpers', () => {
  it('filters by threshold and summarises per class', () => {
    expect(visible(result.results, 0.5).map((r) => r.class_name)).toEqual(['defect']);
    expect(summarize(result.results)).toEqual([
      { label: 'defect', count: 1, best: 0.9 },
      { label: 'ok', count: 1, best: 0.3 },
    ]);
  });

  it('decodes run lengths (first run = background) and picks colours', () => {
    expect([...decodeRle({ size: [2, 3], counts: [1, 2, 3] })]).toEqual([0, 1, 1, 0, 0, 0]);
    expect([...decodeRle({ size: [1, 2], counts: [0, 2] })]).toEqual([1, 1]);
    expect(colorFor({ class_id: 0, class_name: 'a' }, { a: '#112233' })).toBe('#112233');
    expect(colorFor({ class_id: 0, class_name: 'a' }, { a: 'red;background:url(x)' })).toBe('#e6194b');
  });
});

describe('player', () => {
  it('starts as Runtime Free, offline note shown, nothing runs before a model is open', async () => {
    render(<App />);
    expect(await screen.findByTestId('edition')).toHaveTextContent('Runtime Free');
    expect(screen.getByTestId('offline-note')).toBeInTheDocument();
    expect(screen.getByTestId('start')).toBeDisabled();
    expect(screen.getByTestId('device').querySelector('option[value="gpu"]')).toBeDisabled();
  });

  it('opens a model, runs a picture, and the slider hides low scores', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'เปิดโมเดล' }));
    expect(await screen.findByTestId('model-info')).toHaveTextContent('Bottle cap check (TEST)');
    expect(rt.action).toHaveBeenCalledWith({ type: 'openModel', device: 'auto' });
    await user.click(screen.getByTestId('start'));
    const table = await screen.findByTestId('results');
    expect(table).toHaveTextContent('defect');
    expect(table).not.toHaveTextContent('ok');
    const slider = screen.getByTestId('threshold');
    act(() => {
      // jsdom range input: set the value directly
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0.2');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(() => expect(screen.getByTestId('results')).toHaveTextContent('ok'));
    expect(screen.getByTestId('threshold-value')).toHaveTextContent('20%');
    await user.click(screen.getByTestId('export-csv'));
    expect(rt.action).toHaveBeenCalledWith({ type: 'exportResults', format: 'csv', threshold: 0.2 });
    expect(await screen.findByTestId('notice')).toHaveTextContent('r.csv');
  });

  it('RTSP: address hidden, bad address refused, drop shows reconnecting, frames update the view', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'เปิดโมเดล' }));
    await screen.findByTestId('model-info');
    await user.click(screen.getByRole('tab', { name: 'RTSP Camera' }));
    const url = screen.getByTestId('rtsp-url');
    expect(url).toHaveAttribute('type', 'password');
    await user.type(url, 'ftp://cam');
    await user.click(screen.getByTestId('start'));
    expect(await screen.findByTestId('error')).toHaveTextContent('rtsp://');
    await user.clear(url);
    await user.type(url, 'rtsp://u:p@10.0.0.2/live');
    await user.click(screen.getByTestId('start'));
    expect(rt.action).toHaveBeenCalledWith({ type: 'startRtsp', url: 'rtsp://u:p@10.0.0.2/live', every: 1 });
    expect(await screen.findByTestId('stop')).toBeInTheDocument();
    emit({ method: 'stream.status', params: { stream_id: 's1', state: 'reconnecting', retry_in_s: 2 } });
    expect(screen.getByTestId('stream-state')).toHaveTextContent('กำลังเชื่อมต่อใหม่ใน 2 วินาที');
    emit({ method: 'stream.frame', params: { stream_id: 's1', frame, result, fps: 12.5, count: 3 } });
    expect(screen.getByTestId('stats')).toHaveTextContent('12.5 FPS');
    expect(screen.getByTestId('stats')).toHaveTextContent('3 ภาพ');
    emit({
      method: 'stream.status',
      params: { stream_id: 's1', state: 'error', code: 'BT-RUN-0303', message: 'x' },
    });
    expect(screen.getByTestId('error')).toHaveTextContent('BT-RUN-0303');
    expect(screen.getByTestId('start')).toBeInTheDocument();
  });

  it('shows Thai text for a broken package', async () => {
    rt.action.mockResolvedValueOnce({ ok: false, error: { code: 'BT-RUN-0201', message: 'hash mismatch' } });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'เปิดโมเดล' }));
    expect(await screen.findByTestId('error')).toHaveTextContent('ไฟล์ package เสียหรือถูกแก้ไข');
  });

  it('licence panel: sign in lists Runtime licences, password cleared, activation updates the badge', async () => {
    rt.call.mockImplementation(async (method: string) => {
      if (method === 'hello') return { ok: true, value: hello };
      if (method === 'license.sign_in')
        return {
          ok: true,
          value: {
            licenses: [
              { license_id: 'L1', edition: 'runtime-pro', status: 'active', seats: 2, seats_used: 1 },
            ],
          },
        };
      if (method === 'license.activate')
        return {
          ok: true,
          value: { ...licence, edition: 'pro', state: 'active', expires_at: '2027-01-30T00:00:00Z' },
        };
      if (method === 'gpu.status')
        return {
          ok: true,
          value: {
            nvidia_driver: false,
            installed: false,
            version: null,
            can_install: true,
            active: false,
            providers: [],
          },
        };
      return { ok: true, value: {} };
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'License และ GPU' }));
    await user.type(screen.getByTestId('email'), 'a@example.com');
    await user.type(screen.getByTestId('password'), 'pw123456');
    await user.click(screen.getByRole('button', { name: 'เข้าสู่ระบบเพื่อ activate Runtime Pro' }));
    expect(await screen.findByTestId('licence-rows')).toHaveTextContent('seat 1/2');
    expect(screen.getByTestId('password')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Activate บนเครื่องนี้' }));
    await waitFor(() => expect(screen.getByTestId('edition')).toHaveTextContent('Runtime Pro'));
    expect(screen.getByTestId('gpu-state')).toHaveTextContent('ใช้ CPU');
    expect(screen.getByText(/ไม่พบ driver ของ NVIDIA/)).toBeInTheDocument();
  });

  it('licence server unreachable: message says Free keeps working', async () => {
    rt.call.mockImplementation(async (method: string) => {
      if (method === 'hello') return { ok: true, value: hello };
      if (method === 'license.sign_in') return { ok: false, error: { code: 'BT-RUN-0401', message: 'down' } };
      return {
        ok: true,
        value: {
          nvidia_driver: true,
          installed: false,
          version: null,
          can_install: true,
          active: false,
          providers: [],
        },
      };
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'License และ GPU' }));
    await user.type(screen.getByTestId('email'), 'a@example.com');
    await user.type(screen.getByTestId('password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'เข้าสู่ระบบเพื่อ activate Runtime Pro' }));
    expect(await screen.findByTestId('settings-msg')).toHaveTextContent('Runtime Free ยังใช้งานได้ตามปกติ');
  });

  it('D-10 setting on: warns that activation is needed', async () => {
    rt.call.mockImplementation(async (method: string) =>
      method === 'hello'
        ? { ok: true, value: { ...hello, licence: { ...licence, free_requires_activation: true } } }
        : { ok: true, value: {} },
    );
    render(<App />);
    expect(await screen.findByText(/ต้อง activate ก่อนใช้งาน/)).toBeInTheDocument();
  });

  it('outside the app: explains instead of crashing', () => {
    delete (window as unknown as { runtime?: RuntimeBridge }).runtime;
    render(<App />);
    expect(screen.getByText(/ต้องเปิดจากโปรแกรม/)).toBeInTheDocument();
  });
});
