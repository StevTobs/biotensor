import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExportInfo, LicenseStatus } from '../../shared/ipc';
import type { LicenseContextValue } from '../../renderer/src/license/LicenseContext';
import { WorkflowView, patchConfig, problemText, starterGraph } from '../../renderer/src/views/WorkflowView';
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

// BT-04.07 Workflow Designer (sample data only)

const MODEL: ExportInfo = {
  name: 'model-1-sample',
  task: 'classification',
  architecture: 'resnet18',
  classes: ['ตัวอย่าง'],
  created_at: null,
};
const LITE = status({
  state: 'active',
  usable: true,
  features: { 'forge.workflow.enabled': true },
  limits: { 'forge.workflow.max_ai_nodes': 2 },
});
const PRO = status({
  state: 'active',
  usable: true,
  features: {
    'forge.workflow.enabled': true,
    'forge.workflow.versioning': true,
    'forge.workflow.debug': true,
  },
  limits: { 'forge.workflow.max_ai_nodes': -1 },
});

function ctx(s: LicenseStatus | null): LicenseContextValue {
  return { status: s, engineError: null, loading: false, refresh: async () => null, apply: () => undefined };
}

function setup(lic: LicenseStatus, allowed: number) {
  const work = workBridge(
    fakeWork({
      exports: [MODEL],
      flowAllowed: allowed,
      images: [{ id: 7, width: 64, height: 48, class_id: null }],
    }),
  );
  installBridge(licenseBridge(lic), undefined, projectBridge(), work);
  render(<WorkflowView project={openProject()} license={ctx(lic)} />);
  return work;
}

async function pickModel(index = 0) {
  await userEvent.click(
    screen.getAllByTestId('workflow-node-model')[index]?.querySelector('.workflow__node-body') as Element,
  );
  await userEvent.selectOptions(await screen.findByTestId('workflow-model-select'), MODEL.name);
}

afterEach(() => {
  removeBridge();
});

describe('Workflow Designer', () => {
  it('is locked when the licence has no workflow feature', async () => {
    const off = status({ state: 'active', usable: true, features: {} });
    installBridge(licenseBridge(off), undefined, projectBridge(), workBridge());
    render(<WorkflowView project={openProject()} license={ctx(off)} />);
    expect(await screen.findByTestId('workflow-locked')).toBeInTheDocument();
    expect(screen.queryByTestId('workflow-canvas')).not.toBeInTheDocument();
  });

  it('starts with Input → Model → Output and reports the missing model', async () => {
    setup(LITE, 2);
    expect(screen.getAllByTestId('workflow-node-input')).toHaveLength(1);
    expect(screen.getAllByTestId('workflow-node-model')).toHaveLength(1);
    expect(screen.getAllByTestId('workflow-node-output')).toHaveLength(1);
    expect(await screen.findByTestId('workflow-problems')).toHaveTextContent(problemText('model_missing'));
    expect(screen.getByTestId('workflow-run')).toBeDisabled();
    await pickModel();
    await waitFor(() => {
      expect(screen.queryByTestId('workflow-problems')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('workflow-run')).toBeEnabled();
  });

  it('counts AI nodes against the licence limit (Lite: 2) and blocks a third', async () => {
    const work = setup(LITE, 2);
    await userEvent.click(screen.getByTestId('workflow-add-model'));
    await waitFor(() => {
      expect(screen.getByTestId('workflow-ai-nodes')).toHaveTextContent('AI Node 2 / 2');
    });
    expect(screen.queryByTestId('workflow-limit')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('workflow-add-model'));
    expect(await screen.findByTestId('workflow-limit')).toBeInTheDocument();
    expect(screen.getByTestId('workflow-ai-nodes')).toHaveTextContent('AI Node 3 / 2');
    expect(screen.getByTestId('workflow-run')).toBeDisabled();
    // the check went to the host (licence SDK), the page never decides by edition
    expect(work.state.calls.some((c) => c.method === 'workflow.validate')).toBe(true);
  });

  it('shows unlimited AI nodes for Professional and versions a saved workflow', async () => {
    const work = setup(PRO, -1);
    expect(await screen.findByTestId('workflow-ai-nodes')).toHaveTextContent(/unlimited|ไม่จำกัด/);
    await userEvent.type(screen.getByTestId('workflow-name'), 'ตัวอย่าง flow');
    await userEvent.click(screen.getByTestId('workflow-save'));
    expect(await screen.findByTestId('workflow-loaded')).toHaveTextContent('v1');
    await userEvent.click(screen.getByTestId('workflow-save-version'));
    await waitFor(() => {
      expect(screen.getByTestId('workflow-loaded')).toHaveTextContent('v2');
    });
    expect(work.state.workflows).toHaveLength(2);
    expect(await screen.findByTestId('workflow-list')).toHaveTextContent('ตัวอย่าง flow');
  });

  it('hides versioning and debug without those features', async () => {
    setup(LITE, 2);
    await screen.findByTestId('workflow-canvas');
    expect(screen.queryByTestId('workflow-save-version')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workflow-debug')).not.toBeInTheDocument();
  });

  it('runs on the Project and shows the per-node trace', async () => {
    const work = setup(PRO, -1);
    await pickModel();
    await waitFor(() => {
      expect(screen.getByTestId('workflow-run')).toBeEnabled();
    });
    await userEvent.click(screen.getByTestId('workflow-debug'));
    await userEvent.click(screen.getByTestId('workflow-run'));
    expect(await screen.findByTestId('workflow-result')).toHaveTextContent('workflows/runs/20261215-000000');
    expect(screen.getByTestId('workflow-trace')).toBeInTheDocument();
    // BT-04.06.18 numbers per class (sample data)
    const measure = screen.getByTestId('workflow-measure');
    expect(measure).toHaveTextContent('ตัวอย่าง');
    expect(measure).toHaveTextContent('85%');
    const run = work.state.calls.find((c) => c.method === 'workflow.run');
    expect(run?.params).toMatchObject({ debug: true });
  });

  it('previews one Dataset image', async () => {
    setup(PRO, -1);
    await pickModel();
    await waitFor(() => {
      expect(screen.getByTestId('workflow-run')).toBeEnabled();
    });
    await userEvent.selectOptions(await screen.findByTestId('workflow-preview-image'), '7');
    await userEvent.click(screen.getByTestId('workflow-preview'));
    expect(await screen.findByTestId('workflow-preview-labels')).toHaveTextContent('ตัวอย่าง · 90%');
  });

  it('connects and disconnects nodes', async () => {
    setup(PRO, -1);
    await screen.findByTestId('workflow-canvas');
    const edges = () => document.querySelectorAll('.workflow__edge');
    expect(edges()).toHaveLength(2);
    const remove = document.querySelectorAll<HTMLButtonElement>('.workflow__edge-remove');
    fireEvent.click(remove[1] as HTMLButtonElement);
    expect(edges()).toHaveLength(1);
    // model ● → output ●
    fireEvent.click(screen.getAllByTestId('workflow-port-out')[1] as HTMLElement);
    fireEvent.click(screen.getAllByTestId('workflow-port-in')[1] as HTMLElement);
    expect(edges()).toHaveLength(2);
  });

  it('removes a setting when patched with undefined', () => {
    expect(patchConfig({ export: 'a', threshold: 0.5 }, { export: undefined })).toEqual({ threshold: 0.5 });
    const g = starterGraph();
    expect(g.edges).toHaveLength(2);
  });
});
