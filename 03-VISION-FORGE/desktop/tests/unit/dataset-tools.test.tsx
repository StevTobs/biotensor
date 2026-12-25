import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { LicenseProvider } from '../../renderer/src/license/LicenseContext';
import { DatasetToolsPanel } from '../../renderer/src/views/DatasetTools';
import type { DatasetAnalysis, JobInfo } from '../../shared/ipc';
import {
  fakeWork,
  installBridge,
  licenseBridge,
  openProject,
  removeBridge,
  status,
  workBridge,
} from '../helpers/bridge';

/** BT-04.03 Dataset tools panel (sample data only). */
afterEach(() => {
  removeBridge();
});

const DETECTION: DatasetAnalysis = {
  task: 'detection',
  images: 9,
  annotated: 7,
  unannotated: 2,
  per_class: [
    { class_id: 1, name: 'ชิ้นงาน', count: 9, images: 7 },
    { class_id: 2, name: 'รอย', count: 2, images: 2 },
  ],
  labeled: 11,
  imbalance_ratio: 4.5,
  warnings: [{ code: 'imbalanced', ratio: 4.5 }],
  groups: 0,
  leakage: { by_image: 0, by_session: 0 },
  quality_checked: false,
  split: { train: 5, val: 1, test: 1 },
  shapes: {
    objects: { box: 11, polygon: 0, mask: 0 },
    boxes: {
      count: 11,
      width: { min: 3, median: 40, max: 40 },
      height: { min: 3, median: 30, max: 30 },
      area_share: { min: 0.001, median: 0.17, max: 0.17 },
    },
    polygon_points: null,
    invalid: { tiny: 1, outside: 0, degenerate: 0, missing_mask: 0, duplicate: 1 },
    pending_suggestions: 1,
    rejected: 1,
  },
};

// B-08: these tools are Professional features (forge.dataset.quality_analysis / forge.dataset.versioning)
const PRO = status({
  state: 'active',
  usable: true,
  features: { 'forge.dataset.quality_analysis': true, 'forge.dataset.versioning': true },
});
const LITE = status({ state: 'active', usable: true, features: { 'forge.task.classification': true } });

function setup(
  task: 'classification' | 'detection' = 'classification',
  analysis?: DatasetAnalysis,
  licence = PRO,
) {
  const work = workBridge(
    fakeWork({
      ...(analysis ? { analysis } : {}),
      classes: [
        { id: 1, name: 'ดี', color: '#39E6B0' },
        { id: 2, name: 'เสีย', color: '#FF6B8B' },
      ],
      images: [
        ...Array.from({ length: 9 }, (_, i) => ({ id: i + 1, width: 64, height: 48, class_id: 1 })),
        { id: 20, width: 64, height: 48, class_id: 2 },
      ],
    }),
  );
  const bridge = installBridge(licenseBridge(licence), undefined, undefined, work);
  let changed = 0;
  render(
    <LicenseProvider>
      <DatasetToolsPanel
        project={openProject({ task })}
        readOnly={false}
        onChanged={() => {
          changed += 1;
        }}
      />
    </LicenseProvider>,
  );
  return { work, bridge, changed: () => changed };
}

describe('Dataset tools', () => {
  it('B-08: a licence without the features shows a notice and never asks the engine for them', async () => {
    const { work } = setup('classification', undefined, LITE);
    expect(await screen.findByTestId('tools-quality-locked')).toHaveTextContent('ตรวจคุณภาพ Dataset');
    expect(screen.getByTestId('tools-versions-locked')).toHaveTextContent('Dataset Versioning');
    expect(screen.queryByTestId('tools-quality')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tools-freeze')).not.toBeInTheDocument();
    const asked = work.state.calls.map((c) => c.method);
    for (const m of ['dataset.analysis', 'dataset.qualityReport', 'dataset.versions'])
      expect(asked).not.toContain(m);
  });

  it('shows class balance and warns when classes are imbalanced', async () => {
    setup();
    expect(await screen.findByTestId('tools-analysis')).toHaveTextContent('ดี');
    expect(screen.getByTestId('tools-imbalance')).toBeInTheDocument();
    expect(screen.getByTestId('tools-leakage')).toHaveTextContent('ตรวจคุณภาพรูป');
  });

  it('runs the quality check and lists flagged pictures', async () => {
    const { changed } = setup();
    await userEvent.click(await screen.findByTestId('tools-quality'));
    const result = await screen.findByTestId('tools-quality-result');
    expect(result).toHaveTextContent('ภาพเบลอ 1');
    expect(result).toHaveTextContent('มืดเกินไป 1');
    expect(result.querySelectorAll('img')).toHaveLength(2);
    await waitFor(() => expect(changed()).toBeGreaterThan(0));
  });

  it('saves a version split by session and exports it', async () => {
    const { work, bridge } = setup();
    await userEvent.type(await screen.findByTestId('tools-version-name'), 'v1');
    await userEvent.click(screen.getByTestId('tools-freeze'));
    expect(await screen.findByTestId('tools-versions')).toHaveTextContent('v1');
    expect(work.state.calls.find((c) => c.method === 'dataset.freeze')?.params).toEqual({
      name: 'v1',
      split_by: 'session',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Export…' }));
    expect(bridge.work.exportDataset).toHaveBeenCalledWith(1);
    await userEvent.click(screen.getByTestId('tools-export-current'));
    expect(bridge.work.exportDataset).toHaveBeenCalledWith(null);
  });

  it('offers formats that match the project task and imports video with the chosen spacing', async () => {
    const { bridge } = setup('detection');
    const select = await screen.findByTestId('tools-format');
    expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual(['yolo', 'coco', 'voc']);
    await userEvent.click(screen.getByTestId('tools-import-annotations'));
    expect(bridge.work.importAnnotations).toHaveBeenCalledWith('yolo');
    await userEvent.click(screen.getByTestId('tools-import-video'));
    expect(bridge.work.importVideo).toHaveBeenCalledWith({ every_seconds: 1, max_frames: 300 });
  });

  it('Detection: counts drawn objects, shows sizes, problems and unchecked suggestions (B-04)', async () => {
    setup('detection', DETECTION);
    const panel = await screen.findByTestId('tools-analysis');
    expect(screen.getByTestId('tools-coverage')).toHaveTextContent('วาดวัตถุแล้ว 7');
    expect(screen.getByTestId('tools-coverage')).toHaveTextContent('ยังไม่วาด 2');
    expect(screen.getByTestId('tools-coverage')).toHaveTextContent('5 / 1 / 1');
    expect(panel).toHaveTextContent('ชิ้นงาน (7 รูป)9');
    expect(screen.getByTestId('tools-shapes')).toHaveTextContent('กรอบ 11');
    expect(screen.getByTestId('tools-shapes')).toHaveTextContent('3 px / 40 px / 40 px');
    expect(screen.getByTestId('tools-invalid')).toHaveTextContent('เล็กเกินไป');
    expect(screen.getByTestId('tools-invalid')).toHaveTextContent('ซ้อนกันเกือบทั้งหมด');
    expect(screen.getByTestId('tools-invalid')).not.toHaveTextContent('ไฟล์ Mask หาย');
    expect(screen.getByTestId('tools-pending')).toHaveTextContent('1 รายการ');
    expect(screen.getByTestId('tools-export-format')).toHaveTextContent('COCO');
  });

  it('Classification keeps its label wording and folder export', async () => {
    setup();
    await screen.findByTestId('tools-analysis');
    expect(screen.queryByTestId('tools-shapes')).toBeNull();
    expect(screen.getByTestId('tools-export-format')).toHaveTextContent('labels.csv');
  });

  it('after a COCO export, says where it went and what was left out', async () => {
    const { work } = setup('detection', DETECTION);
    const done: JobInfo = {
      id: 'dataset-export-job',
      kind: 'dataset_export',
      status: 'completed',
      progress: 1,
      result: {
        folder: 'D:\\Out\\Sample-dataset',
        format: 'coco',
        images: 9,
        annotations: 11,
        left_out: { images: 0, masks: 0, unchecked_or_rejected: 2 },
      },
      error: null,
    } as JobInfo;
    work.state.jobs.set(done.id, done);
    await userEvent.click(await screen.findByTestId('tools-export-current'));
    const note = await screen.findByTestId('tools-note');
    expect(note).toHaveTextContent('COCO');
    expect(note).toHaveTextContent('Sample-dataset');
    expect(note).toHaveTextContent('ไม่ได้รวม 2 รายการ');
  });
});
