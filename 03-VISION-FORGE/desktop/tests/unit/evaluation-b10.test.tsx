import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DetectionEvaluation, TrainingRun } from '../../shared/ipc';
import { EvaluationView } from '../../renderer/src/views/EvaluationView';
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

// B-10: Dice (instance segmentation) and the Detection confusion matrix on the Evaluation page. Sample data only.

const PRO = status({ state: 'active', usable: true });

afterEach(() => {
  removeBridge();
});

const RUN = {
  id: 1,
  architecture: 'maskrcnn_resnet50_fpn_v2',
  status: 'completed',
  error_code: null,
  started_at: '2026-12-25T01:00:00Z',
  ended_at: '2026-12-25T01:05:00Z',
  hardware: { device: 'cpu', gpu: null },
  model: { id: 1, name: 'model-1' },
  test_accuracy: null,
  test_map50: 0.6,
} as unknown as TrainingRun;

const CLASS = (dice?: number | null) => ({
  ap50: 0.6,
  ap: 0.4,
  precision: 0.7,
  recall: 0.6,
  f1: 0.65,
  support: 5,
  tp: 3,
  fp: 1,
  fn: 2,
  ...(dice === undefined ? {} : { dice }),
});

function evaluation(over: Partial<DetectionEvaluation>): DetectionEvaluation {
  return {
    task: 'detection',
    images: 3,
    objects: 10,
    map50: 0.6,
    map: 0.4,
    precision: 0.7,
    recall: 0.6,
    f1: 0.65,
    mean_iou: 0.75,
    iou_kind: 'box',
    score_threshold: 0.5,
    per_class: [CLASS(), CLASS()],
    curves: { pr: [], f1_confidence: [] },
    errors: [],
    ...over,
  };
}

function show(ev: DetectionEvaluation, task: 'detection' | 'instance-segmentation') {
  installBridge(
    licenseBridge(PRO),
    undefined,
    projectBridge(),
    workBridge(
      fakeWork({
        runs: [RUN],
        runDetail: {
          run_id: 1,
          epochs: [{ epoch: 1, train_loss: 1, val_map50: 0.5 }],
          classes: [
            { id: 1, name: 'กุ้ง' },
            { id: 2, name: 'ปู' },
          ],
          split: { train: 8, val: 2, test: 3 },
          evaluation: ev,
        },
      }),
    ),
  );
  render(<EvaluationView project={openProject({ task })} />);
}

describe('B-10 Evaluation: Detection confusion matrix and Dice', () => {
  it('shows the Detection confusion matrix with a background row, a missed column and its rules', async () => {
    show(
      evaluation({
        iou_threshold: 0.5,
        confusion_matrix: [
          [3, 1, 1],
          [0, 4, 1],
          [2, 0, 0],
        ],
      }),
      'detection',
    );
    const table = await screen.findByTestId('evaluation-detection-confusion');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4); // header + 2 classes + background
    expect(rows[0]).toHaveTextContent('กุ้ง');
    expect(rows[0]).toHaveTextContent('ปู');
    expect(rows[0]).toHaveTextContent('ไม่พบ');
    expect(
      within(rows[1]!)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['3', '1', '1']);
    expect(rows[3]).toHaveTextContent('พื้นหลัง');
    expect(
      within(rows[3]!)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['2', '0', '—']);
    const rule = screen.getByTestId('evaluation-detection-confusion-rule');
    expect(rule).toHaveTextContent('IoU ≥ 0.50');
    expect(rule).toHaveTextContent('Confidence ≥ 0.50');
    expect(rule).toHaveTextContent('กรอบ');
    // Detection has no Dice
    expect(screen.queryByTestId('evaluation-dice')).not.toBeInTheDocument();
    // the classification matrix is not used for object detection
    expect(screen.queryByTestId('evaluation-confusion')).not.toBeInTheDocument();
  });

  it('shows Dice for instance segmentation, per Class too, and a dash where a Class has no pixels', async () => {
    show(
      evaluation({
        task: 'instance-segmentation',
        iou_kind: 'mask',
        dice: 0.8125,
        matched_dice: 0.9,
        per_class: [CLASS(0.8125), CLASS(null)],
        confusion_matrix: [
          [3, 0, 2],
          [0, 0, 0],
          [1, 0, 0],
        ],
      }),
      'instance-segmentation',
    );
    const dice = await screen.findByTestId('evaluation-dice');
    expect(dice).toHaveTextContent('Dice');
    expect(dice).toHaveTextContent('81.3');
    const perClass = screen.getByTestId('evaluation-per-class');
    expect(
      within(perClass)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toContain('Dice');
    const rows = within(perClass).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('81.3');
    expect(rows[2]).toHaveTextContent('—');
    expect(screen.getByTestId('evaluation-detection-confusion-rule')).toHaveTextContent('Mask');
    expect(screen.getByTestId('evaluation-kpis').parentElement).toHaveTextContent(
      'Dice เฉลี่ยของวัตถุที่ตรวจถูก 90',
    );
  });

  it('an older run without the new numbers shows no Dice and no Detection matrix instead of made-up values', async () => {
    show(evaluation({ task: 'instance-segmentation', iou_kind: 'mask' }), 'instance-segmentation');
    await screen.findByTestId('evaluation-kpis');
    expect(screen.queryByTestId('evaluation-dice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('evaluation-detection-confusion')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('evaluation-per-class')).queryByText('Dice')).not.toBeInTheDocument();
  });

  it('Dice that has no value (no pixels anywhere) shows a dash, not 0%', async () => {
    show(
      evaluation({ task: 'instance-segmentation', iou_kind: 'mask', dice: null }),
      'instance-segmentation',
    );
    expect(await screen.findByTestId('evaluation-dice')).toHaveTextContent('—');
  });
});
