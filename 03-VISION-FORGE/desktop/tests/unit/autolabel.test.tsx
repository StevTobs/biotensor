import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExportInfo } from '../../shared/ipc';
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
});
