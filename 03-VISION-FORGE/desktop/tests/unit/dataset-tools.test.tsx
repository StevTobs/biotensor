import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { DatasetToolsPanel } from '../../renderer/src/views/DatasetTools';
import { fakeWork, installBridge, openProject, removeBridge, workBridge } from '../helpers/bridge';

/** BT-04.03 Dataset tools panel (sample data only). */
afterEach(() => {
  removeBridge();
});

function setup(task: 'classification' | 'detection' = 'classification') {
  const work = workBridge(
    fakeWork({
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
  const bridge = installBridge(undefined, undefined, undefined, work);
  let changed = 0;
  render(
    <DatasetToolsPanel
      project={openProject({ task })}
      readOnly={false}
      onChanged={() => {
        changed += 1;
      }}
    />,
  );
  return { work, bridge, changed: () => changed };
}

describe('Dataset tools', () => {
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
});
