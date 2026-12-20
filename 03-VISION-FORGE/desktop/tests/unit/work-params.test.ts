import { describe, expect, it } from 'vitest';
import {
  WORK_TIMEOUT_MS,
  imageMimeFor,
  isExportName,
  isWorkMethod,
  parseImageUrl,
  parsePreviewUrl,
  sanitizeWorkParams,
  parseRange,
  videoMimeFor,
} from '../../electron/main/work-params';

const JOB = '7a3c2f4e-0000-4000-8000-000000000001';

describe('work IPC params', () => {
  it('BT-04.04.12 auto label takes a model name or the COCO source, never both', () => {
    expect(isWorkMethod('annotation.cocoInfo')).toBe(true);
    expect(sanitizeWorkParams('annotation.cocoInfo', {})).toEqual({});
    expect(sanitizeWorkParams('annotation.autoLabel', { source: 'coco', threshold: 0.4 })).toEqual({
      source: 'coco',
      threshold: 0.4,
    });
    expect(sanitizeWorkParams('annotation.autoLabel', { name: 'model-1', source: 'model' })).toEqual({
      name: 'model-1',
    });
    expect(sanitizeWorkParams('annotation.autoLabel', { name: 'model-1', source: 'coco' })).toBeNull();
    expect(sanitizeWorkParams('annotation.autoLabel', { source: 'yolo', name: 'model-1' })).toBeNull();
    expect(sanitizeWorkParams('annotation.autoLabel', {})).toBeNull();
  });

  it('knows only the listed methods', () => {
    expect(isWorkMethod('dataset.list')).toBe(true);
    expect(sanitizeWorkParams('dataset.position', { image_id: 7, filter: 'all' })).toEqual({
      image_id: 7,
      filter: 'all',
    });
    for (const bad of [
      { image_id: 0, filter: 'all' },
      { image_id: '7', filter: 'all' },
      { image_id: 7, filter: 'x' },
      { image_id: 7, filter: 'all', extra: 1 },
      { image_id: 7 },
    ])
      expect(sanitizeWorkParams('dataset.position', bad)).toBeNull();
    expect(isWorkMethod('train.start')).toBe(true);
    for (const bad of [
      'dataset.import',
      'export.predict',
      'export.path',
      'dataset.imageFile',
      '__proto__',
      1,
    ])
      expect(isWorkMethod(bad)).toBe(false);
  });

  it('passes valid requests through unchanged', () => {
    expect(sanitizeWorkParams('dataset.list', { offset: 0, limit: 120, filter: 'unlabeled' })).toEqual({
      offset: 0,
      limit: 120,
      filter: 'unlabeled',
    });
    expect(sanitizeWorkParams('annotation.setLabel', { image_ids: [1, 2], class_id: null })).toEqual({
      image_ids: [1, 2],
      class_id: null,
    });
    expect(sanitizeWorkParams('class.create', { name: 'ดี', color: '#39E6B0' })).toEqual({
      name: 'ดี',
      color: '#39E6B0',
    });
    expect(sanitizeWorkParams('job.get', { id: JOB })).toEqual({ id: JOB });
    expect(sanitizeWorkParams('train.start', { epochs: 20, device: 'cuda', learning_rate: 0.001 })).toEqual({
      epochs: 20,
      device: 'cuda',
      learning_rate: 0.001,
    });
    expect(sanitizeWorkParams('dataset.stats', {})).toEqual({});
    expect(sanitizeWorkParams('history.undo', {})).toEqual({});
    expect(sanitizeWorkParams('history.redo', { steps: 5 })).toBeNull();
  });

  it('refuses unknown fields, wrong types and out-of-range values', () => {
    const bad: [Parameters<typeof sanitizeWorkParams>[0], unknown][] = [
      ['dataset.stats', { x: 1 }],
      ['dataset.list', { offset: 0, limit: 501, filter: 'all' }],
      ['dataset.list', { offset: -1, limit: 10, filter: 'all' }],
      ['dataset.list', { offset: 0, limit: 10, filter: 'everything' }],
      ['dataset.list', { offset: 0, limit: 10, filter: 'all', path: 'C:/' }],
      ['dataset.remove', { image_ids: [] }],
      ['dataset.remove', { image_ids: [0] }],
      ['dataset.remove', { image_ids: ['1'] }],
      ['class.create', { name: '' }],
      ['class.create', { name: 'x', color: 'red' }],
      ['class.update', { id: 1 }],
      ['annotation.setLabel', { image_ids: [1], class_id: 1.5 }],
      ['job.get', { id: '../etc' }],
      ['train.start', { epochs: 0 }],
      ['train.start', { epochs: 301 }],
      ['train.start', { batch_size: 2.5 }],
      ['train.start', { learning_rate: Number.NaN }],
      ['train.start', { device: 'tpu' }],
      ['train.start', { architecture: '../../x' }],
      ['train.start', { pretrained: 'yes' }],
      ['train.start', { manifest: 'x' }],
      ['export.run', { model_id: -1 }],
      ['dataset.stats', null],
      ['dataset.stats', []],
    ];
    for (const [method, raw] of bad)
      expect(sanitizeWorkParams(method, raw), `${method} ${JSON.stringify(raw)}`).toBeNull();
  });

  it('gives slow methods a longer timeout', () => {
    expect(WORK_TIMEOUT_MS['train.options']).toBeGreaterThan(WORK_TIMEOUT_MS['dataset.list']);
  });

  it('accepts export names without folders only', () => {
    expect(isExportName('Sample-model1-20261214-101500')).toBe(true);
    for (const bad of ['', '../x', 'a/b', 'a\\b', '.hidden', 'x'.repeat(65), 5])
      expect(isExportName(bad)).toBe(false);
  });

  it('parses only well-formed image URLs', () => {
    expect(parseImageUrl('bt-image://thumb/12?p=abc')).toEqual({ kind: 'thumb', id: 12 });
    expect(parseImageUrl('bt-image://full/3')).toEqual({ kind: 'full', id: 3 });
    for (const bad of ['bt-image://thumb/0', 'bt-image://raw/1', 'file:///C:/x.png', 'bt-image://thumb/../1'])
      expect(parseImageUrl(bad)).toBeNull();
  });

  it('parses only well-formed video test frame URLs (BT-04.06.11)', () => {
    const job = '0f8e2c1a-1b2c-4d3e-8f90-123456789abc';
    expect(parsePreviewUrl(`bt-image://preview/${job}/0`)).toEqual({ jobId: job, index: 0 });
    expect(parsePreviewUrl(`bt-image://preview/${job}/299?x=1`)).toEqual({ jobId: job, index: 299 });
    for (const bad of [
      `bt-image://preview/${job}/300`,
      `bt-image://preview/${job}/-1`,
      `bt-image://preview/${job}/../1`,
      'bt-image://preview/../../etc/0',
      `bt-image://preview/${job.toUpperCase()}/0`,
      `bt-image://thumb/${job}/0`,
      'bt-image://thumb/12',
    ])
      expect(parsePreviewUrl(bad)).toBeNull();
  });

  it('serves only picture content types', () => {
    expect(imageMimeFor('a/b/x.JPG')).toBe('image/jpeg');
    expect(imageMimeFor('x.webp')).toBe('image/webp');
    expect(imageMimeFor('x.html')).toBeNull();
    expect(imageMimeFor('noext')).toBeNull();
  });
});

describe('test video streaming (BT-04.06.11)', () => {
  it('serves only formats Chromium plays', () => {
    expect(videoMimeFor('C:/v/a.MP4')).toBe('video/mp4');
    expect(videoMimeFor('/v/a.webm')).toBe('video/webm');
    expect(videoMimeFor('/v/a.avi')).toBeNull();
    expect(videoMimeFor('/v/a.wmv')).toBeNull();
  });

  it('parses one byte range', () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange('bytes=0-', 100)).toEqual([0, 99]);
    expect(parseRange('bytes=10-19', 100)).toEqual([10, 19]);
    expect(parseRange('bytes=90-500', 100)).toEqual([90, 99]);
    expect(parseRange('bytes=-10', 100)).toEqual([90, 99]);
    expect(parseRange('bytes=100-', 100)).toBe('invalid');
    expect(parseRange('bytes=20-10', 100)).toBe('invalid');
    expect(parseRange('bytes=0-1,5-6', 100)).toBe('invalid');
    expect(parseRange('items=0-1', 100)).toBe('invalid');
  });
});
