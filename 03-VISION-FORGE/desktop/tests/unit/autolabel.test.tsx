import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExportInfo, JobInfo, TrainingRun } from '../../shared/ipc';
import { AutoLabelPanel } from '../../renderer/src/annotate/AutoLabelPanel';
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

// BT-04.04.12 / .14 / .15 (sample data only)

const PRO = status({ state: 'active', usable: true, features: { 'forge.annotation.ai_assist': true } });
const LITE = status({ state: 'active', usable: true, features: {} });
const MODEL: ExportInfo = {
  name: 'model-1-sample',
  task: 'detection',
  architecture: 'fasterrcnn_mobilenet_v3_large_fpn',
  classes: ['ตัวอย่าง'],
  created_at: null,
};

function setup(work = workBridge()) {
  installBridge(licenseBridge(PRO), undefined, projectBridge(), work);
  return work;
}

afterEach(() => {
  removeBridge();
});

describe('Auto Label panel', () => {
  it('is locked without the AI-assist feature', async () => {
    setup(workBridge(fakeWork({ exports: [MODEL] })));
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={LITE}
        onChanged={() => undefined}
      />,
    );
    expect(await screen.findByTestId('autolabel-locked')).toBeInTheDocument();
    expect(screen.queryByTestId('autolabel-start')).not.toBeInTheDocument();
  });

  it('asks for a trained model of the same task first', async () => {
    setup(workBridge(fakeWork({ exports: [{ ...MODEL, task: 'classification' }] })));
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    expect(await screen.findByTestId('autolabel-no-model')).toBeInTheDocument();
  });

  it('sends the chosen threshold and reports the suggestions', async () => {
    let changed = 0;
    const work = setup(workBridge(fakeWork({ exports: [MODEL] })));
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => {
          changed += 1;
        }}
      />,
    );
    const slider = await screen.findByTestId('autolabel-threshold');
    // range inputs: set the value directly, then fire change
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(slider, { target: { value: '0.8' } });
    await userEvent.click(screen.getByTestId('autolabel-start'));
    expect(await screen.findByTestId('autolabel-note')).toHaveTextContent('3');
    expect(work.state.calls.find((c) => c.method === 'annotation.autoLabel')?.params).toEqual({
      name: 'model-1-sample',
      threshold: 0.8,
      scope: 'unlabeled',
    });
    expect(changed).toBe(1);
  });

  it('learn and suggest: quick training, export, then labels for the rest, in one click', async () => {
    const done = (id: string, kind: JobInfo['kind'], result: unknown): JobInfo => ({
      id,
      kind,
      status: 'completed',
      progress: 1,
      detail: {},
      result,
      error: null,
    });
    const fake = fakeWork({ runs: [{ id: 1, model: { id: 9 } } as unknown as TrainingRun] });
    fake.jobs.set('train-job', done('train-job', 'train', {}));
    fake.jobs.set('export-job', done('export-job', 'export', { name: 'sample-model1' }));
    const work = setup(workBridge(fake));
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    // offered even before any model exists
    expect(await screen.findByTestId('autolabel-no-model')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('autolabel-learn'));
    expect(await screen.findByTestId('autolabel-note', {}, { timeout: 5000 })).toHaveTextContent('3');
    const calls = work.state.calls
      .map((c) => c.method)
      .filter(
        (m) =>
          !m.startsWith('job.') &&
          !m.endsWith('.list') &&
          m !== 'annotation.pending' &&
          m !== 'annotation.cocoInfo',
      );
    expect(calls).toEqual(['train.start', 'train.runs', 'export.run', 'annotation.autoLabel']);
    expect(work.state.calls.find((c) => c.method === 'train.start')?.params).toEqual({
      epochs: 15,
      patience: 5,
    });
    expect(work.state.calls.find((c) => c.method === 'export.run')?.params).toEqual({ model_id: 9 });
    expect(work.state.calls.find((c) => c.method === 'annotation.autoLabel')?.params).toMatchObject({
      name: 'sample-model1',
      scope: 'unlabeled',
    });
  });

  it('learn and suggest explains a dataset that is not ready', async () => {
    const fake = fakeWork();
    const work = workBridge(fake);
    const original = work.call;
    work.call = async (method: string, params: unknown) =>
      method === 'train.start'
        ? {
            ok: false,
            error: {
              code: 'BT-ENG-2202',
              message: 'every class needs at least 3 labelled images',
              data: { reason: 'per_class', classes: ['ตัวอย่าง'], min_per_class: 3 },
            },
          }
        : original(method as never, params as never);
    setup(work);
    render(
      <AutoLabelPanel
        project={openProject({ task: 'classification' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    await userEvent.click(await screen.findByTestId('autolabel-learn'));
    expect(await screen.findByTestId('autolabel-error')).toBeInTheDocument();
    expect(screen.getByTestId('autolabel-learn')).not.toBeDisabled();
  });

  it('accepts all waiting suggestions', async () => {
    const work = setup(
      workBridge(
        fakeWork({
          exports: [MODEL],
          pending: [
            { id: 5, image_id: 1, class_id: 1, kind: 'box', confidence: 0.6, origin: 'model' },
            { id: 6, image_id: 2, class_id: 1, kind: 'box', confidence: 0.7, origin: 'model' },
          ],
        }),
      ),
    );
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    await userEvent.click(await screen.findByTestId('autolabel-accept-all'));
    await waitFor(() =>
      expect(work.state.calls.find((c) => c.method === 'annotation.review')?.params).toEqual({
        annotation_ids: [5, 6],
        review: 'accepted',
      }),
    );
  });

  it('offers the ready-made COCO detector for matching Classes (no training)', async () => {
    const work = setup(workBridge(fakeWork({ exports: [] })));
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    expect(await screen.findByTestId('autolabel-coco-matches')).toHaveTextContent('car');
    expect(screen.getByTestId('autolabel-coco-download')).toHaveTextContent('78 MB');
    expect(screen.getByTestId('autolabel-coco-credit')).toHaveTextContent('COCO');
    await userEvent.click(screen.getByTestId('autolabel-coco-start'));
    await waitFor(() =>
      expect(work.state.calls.find((c) => c.method === 'annotation.autoLabel')?.params).toEqual({
        source: 'coco',
        threshold: 0.5,
        scope: 'unlabeled',
      }),
    );
    expect(await screen.findByTestId('autolabel-note')).toHaveTextContent('3');
  });

  it('explains how to name Classes when none matches COCO', async () => {
    setup(
      workBridge(
        fakeWork({
          coco: { available: true, task_ok: true, matches: [], downloaded: true, bytes: 1 },
        }),
      ),
    );
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    expect(await screen.findByTestId('autolabel-coco-nomatch')).toHaveTextContent('person');
    expect(screen.queryByTestId('autolabel-coco-start')).not.toBeInTheDocument();
  });

  it('does not offer COCO to classification projects', async () => {
    const work = setup(workBridge(fakeWork({ exports: [] })));
    render(
      <AutoLabelPanel
        project={openProject({ task: 'classification' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    expect(await screen.findByTestId('autolabel-cycle')).toBeInTheDocument();
    expect(screen.queryByTestId('autolabel-coco')).not.toBeInTheDocument();
    expect(work.state.calls.some((c) => c.method === 'annotation.cocoInfo')).toBe(false);
  });

  it('says why nothing was suggested and what to do', async () => {
    setup(
      workBridge(
        fakeWork({
          exports: [MODEL],
          autoLabelResult: { images: 5, labelled: 0, suggestions: 0, unreadable: 0, unknown_classes: [] },
        }),
      ),
    );
    render(
      <AutoLabelPanel
        project={openProject({ task: 'detection' })}
        license={PRO}
        onChanged={() => undefined}
      />,
    );
    await userEvent.click(await screen.findByTestId('autolabel-start'));
    const note = await screen.findByTestId('autolabel-note');
    expect(note).toHaveTextContent('20–50');
    expect(note).toHaveTextContent('COCO');
  });
});
