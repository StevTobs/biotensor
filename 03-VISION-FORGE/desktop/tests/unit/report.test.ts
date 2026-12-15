// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decodeFrame, escapeHtml, reportHtml } from '../../electron/main/report';

const RUN = {
  id: 4,
  architecture: 'mobilenet_v3_large',
  status: 'completed',
  started_at: '2026-12-14T10:00:00Z',
  ended_at: '2026-12-14T10:05:00Z',
  config: { epochs: 10, batch_size: 8, image_size: 224, seed: 42, learning_rate: 0.0005 },
  hardware: { device: 'cpu' },
  model: { name: 'model-4', version: 3, sha256: 'abcdef123456' },
  dataset_version: { name: 'v2' },
};

describe('evaluation report', () => {
  it('escapes every value and contains no script', () => {
    const html = reportHtml(
      { ...RUN, architecture: '<script>alert(1)</script>' },
      {
        run_id: 4,
        epochs: [
          { epoch: 1, train_loss: 1, val_accuracy: 0.5 },
          { epoch: 2, train_loss: 0.5, val_accuracy: 0.7 },
        ],
        evaluation: {
          task: 'classification',
          images: 10,
          accuracy: 0.8,
          per_class: [{ precision: 1, recall: 0.5, f1: 0.66, support: 4 }],
        },
        classes: [{ id: 1, name: '"><img src=x onerror=alert(1)>' }],
        split: { train: 7, val: 2, test: 1 },
      },
      'Sample & <Project>',
      new Date('2026-12-15T00:00:00Z'),
    );
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Sample &amp; &lt;Project&gt;');
    expect(html).toContain('80.0%');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('<polyline');
  });

  it('shows detection numbers for detection runs', () => {
    const html = reportHtml(
      RUN,
      {
        run_id: 4,
        epochs: [],
        evaluation: { task: 'detection', images: 3, map50: 0.72, map: 0.4, iou_kind: 'box', per_class: [] },
        classes: [],
        split: {},
      },
      'P',
      new Date(),
    );
    expect(html).toContain('mAP@0.5');
    expect(html).toContain('72.0%');
  });

  it('escapeHtml turns objects into a dash', () => {
    expect(escapeHtml({ a: 1 })).toBe('-');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(`'"`)).toBe('&#39;&quot;');
  });
});

describe('camera frames', () => {
  it('accepts PNG and JPEG data URLs with the right magic bytes only', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]).toString('base64');
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]).toString('base64');
    expect(decodeFrame(`data:image/png;base64,${png}`)?.ext).toBe('png');
    expect(decodeFrame(`data:image/jpeg;base64,${jpg}`)?.ext).toBe('jpg');
    expect(decodeFrame(`data:image/png;base64,${jpg}`)).toBeNull();
    expect(decodeFrame('data:text/html;base64,PGh0bWw+')).toBeNull();
    expect(decodeFrame(`data:image/png;base64,${png}<`)).toBeNull();
    expect(decodeFrame(42)).toBeNull();
    expect(decodeFrame(`data:image/png;base64,${'A'.repeat(12 * 1024 * 1024)}`)).toBeNull();
  });
});
