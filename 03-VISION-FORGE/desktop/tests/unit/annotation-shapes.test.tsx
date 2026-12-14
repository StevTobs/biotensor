import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LicenseStatus, Shape } from '../../shared/ipc';
import {
  dragBox,
  hitTest,
  paintCircle,
  paintLine,
  pointInPolygon,
  rleDecode,
  rleEncode,
  toSaved,
} from '../../renderer/src/annotate/geometry';
import { toolsFor } from '../../renderer/src/annotate/ShapeEditor';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
import { fakeWork, installBridge, openProject, removeBridge, status, workBridge } from '../helpers/bridge';

/** BT-04.04 annotation for Detection / Segmentation (sample data only). */
afterEach(() => {
  removeBridge();
});

beforeAll(() => {
  // jsdom has no canvas: the mask layer is drawn only when a context exists.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

describe('shape geometry', () => {
  it('round-trips masks through run-length encoding', () => {
    const bits = new Uint8Array(6 * 4);
    paintCircle(bits, 6, 4, 3, 2, 1.2, 1);
    const rle = rleEncode(bits, 6, 4);
    expect(rle.size).toEqual([4, 6]);
    expect(rle.counts.reduce((a, b) => a + b, 0)).toBe(24);
    expect(rleDecode(rle)).toEqual(bits);
    expect(rleEncode(new Uint8Array(4), 2, 2).counts).toEqual([4]);
    expect(rleEncode(new Uint8Array([1, 1, 0, 0]), 2, 2).counts).toEqual([0, 2, 2]);
  });

  it('paints and erases strokes', () => {
    const bits = new Uint8Array(20 * 10);
    paintLine(bits, 20, 10, 2, 5, 17, 5, 2, 1);
    expect(bits[5 * 20 + 10]).toBe(1);
    paintLine(bits, 20, 10, 0, 5, 20, 5, 4, 0);
    expect(bits.every((b) => b === 0)).toBe(true);
  });

  it('normalises dragged boxes and hit-tests shapes', () => {
    expect(dragBox(50, 40, 10, 5, 100, 100)).toEqual([10, 5, 40, 35]);
    expect(dragBox(-5, -5, 200, 300, 100, 80)).toEqual([0, 0, 100, 80]);
    const tri: [number, number][] = [
      [0, 0],
      [10, 0],
      [0, 10],
    ];
    expect(pointInPolygon(2, 2, tri)).toBe(true);
    expect(pointInPolygon(9, 9, tri)).toBe(false);
    const shapes: Shape[] = [
      { class_id: 1, kind: 'box', box: [0, 0, 50, 50] },
      { class_id: 2, kind: 'polygon', points: tri },
    ];
    expect(hitTest(shapes, 2, 2, new Map(), 100)).toBe(1);
    expect(hitTest(shapes, 40, 40, new Map(), 100)).toBe(0);
    expect(hitTest(shapes, 90, 90, new Map(), 100)).toBe(-1);
  });

  it('saves only the fields the engine host accepts', () => {
    expect(toSaved({ id: 3, class_id: 1, kind: 'box', box: [1, 2, 3, 4], points: [[0, 0]] })).toEqual({
      class_id: 1,
      kind: 'box',
      box: [1, 2, 3, 4],
      origin: 'manual',
      confidence: null,
      review: 'none',
    });
  });

  it('offers boxes for Detection and polygons / masks for Segmentation', () => {
    expect(toolsFor('detection')).toEqual(['select', 'box']);
    expect(toolsFor('instance-segmentation')).toContain('brush');
    // BT-04.04.13 Smart Select only with the AI-assist licence feature, and never on Detection
    expect(toolsFor('instance-segmentation')).not.toContain('smart');
    expect(toolsFor('instance-segmentation', true)).toContain('smart');
    expect(toolsFor('detection', true)).not.toContain('smart');
  });
});

function setup(
  task: 'detection' | 'instance-segmentation',
  shapes?: Map<number, Shape[]>,
  license: LicenseStatus | null = null,
) {
  const work = workBridge(
    fakeWork({
      classes: [
        { id: 1, name: 'กุ้ง', color: '#39E6B0' },
        { id: 2, name: 'ตำหนิ', color: '#FF6B8B' },
      ],
      images: [
        { id: 1, width: 200, height: 100, class_id: null, shapes: 0 },
        { id: 2, width: 200, height: 100, class_id: null, shapes: 0 },
      ],
      ...(shapes ? { shapes } : {}),
    }),
  );
  installBridge(undefined, undefined, undefined, work);
  render(<AnnotationView project={openProject({ task })} license={license} />);
  return work;
}

/** jsdom has no layout: give the drawing surface the picture's size so clicks map 1:1 to pixels. */
async function surface(): Promise<Element> {
  const svg = await screen.findByTestId('shape-surface');
  svg.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 200,
    height: 100,
    right: 200,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  return svg;
}

describe('Shape editor', () => {
  it('Smart Select cuts an object out of a box and refines it with clicks (BT-04.04.13)', async () => {
    const lic = status({ state: 'active', usable: true, features: { 'forge.annotation.ai_assist': true } });
    const work = setup('instance-segmentation', undefined, lic);
    await userEvent.click(await screen.findByTestId('tool-smart'));
    expect(screen.getByTestId('smart-hint')).toHaveTextContent(/ลากกรอบ|Drag a box/);
    const svg = await surface();
    fireEvent.pointerDown(svg, { clientX: 20, clientY: 20, button: 0, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 100, clientY: 80, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 100, clientY: 80, pointerId: 1 });
    expect(await screen.findByTestId('smart-box')).toBeInTheDocument();
    await waitFor(() => {
      expect(work.state.shapes?.get(1)).toEqual([expect.objectContaining({ class_id: 1, kind: 'mask' })]);
    });
    const first = work.state.calls.find((c) => c.method === 'annotation.segmentAssist');
    expect(first?.params).toMatchObject({ image_id: 1, box: [20, 20, 80, 60], include: [], exclude: [] });
    // Alt + click inside the box marks background and replaces the same mask (not a second one)
    fireEvent.pointerDown(svg, { clientX: 60, clientY: 50, button: 0, pointerId: 1, altKey: true });
    await waitFor(() => {
      expect(work.state.calls.filter((c) => c.method === 'annotation.segmentAssist')).toHaveLength(2);
    });
    const second = work.state.calls.filter((c) => c.method === 'annotation.segmentAssist')[1];
    expect(second?.params).toMatchObject({ exclude: [[60, 50]], include: [] });
    await waitFor(() => {
      expect(work.state.shapes?.get(1)).toHaveLength(1);
    });
  });

  it('has no Smart Select without the AI-assist feature', async () => {
    setup('instance-segmentation');
    await screen.findByTestId('shape-surface');
    expect(screen.queryByTestId('tool-smart')).toBeNull();
  });

  it('draws a box with the active class and auto-saves it', async () => {
    const work = setup('detection');
    await screen.findByTestId('shape-surface');
    expect(screen.queryByTestId('tool-polygon')).toBeNull();
    const svg = await surface();
    fireEvent.pointerDown(svg, { clientX: 20, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 80, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 80, clientY: 60, pointerId: 1 });
    expect(await screen.findAllByTestId('shape-box')).toHaveLength(1);
    await waitFor(() => {
      expect(work.state.shapes?.get(1)).toEqual([
        expect.objectContaining({ class_id: 1, kind: 'box', box: [20, 10, 60, 50] }),
      ]);
    });
    expect(screen.getByTestId('shape-save-status')).toHaveTextContent('บันทึกแล้ว');
  });

  it('draws a polygon, undoes it and copies shapes to the next picture', async () => {
    const work = setup('instance-segmentation');
    await screen.findByTestId('shape-surface');
    await userEvent.click(screen.getByTestId('tool-polygon'));
    const svg = await surface();
    for (const [x, y] of [
      [10, 10],
      [60, 10],
      [30, 50],
    ])
      fireEvent.pointerDown(svg, { clientX: x, clientY: y, button: 0, pointerId: 1 });
    fireEvent.doubleClick(svg);
    expect(await screen.findAllByTestId('shape-polygon')).toHaveLength(1);
    const stage = screen.getByTestId('annotation-stage');
    fireEvent.keyDown(stage, { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(screen.queryAllByTestId('shape-polygon')).toHaveLength(0);
    });
    fireEvent.keyDown(stage, { key: 'y', ctrlKey: true });
    expect(await screen.findAllByTestId('shape-polygon')).toHaveLength(1);
    await waitFor(() => {
      expect(work.state.shapes?.get(1)?.[0]?.kind).toBe('polygon');
    });
    fireEvent.keyDown(stage, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByTestId('copy-previous')).not.toBeDisabled();
    });
    await userEvent.click(screen.getByTestId('copy-previous'));
    await waitFor(() => {
      expect(work.state.shapes?.get(2)?.[0]?.kind).toBe('polygon');
    });
  });

  it('accepts model shapes on review and checks annotation quality', async () => {
    const work = setup(
      'detection',
      new Map([
        [
          1,
          [
            {
              id: 7,
              class_id: 2,
              kind: 'box',
              box: [5, 5, 40, 40],
              origin: 'model',
              confidence: 0.4,
              review: 'none',
            },
          ],
        ],
      ]),
    );
    await userEvent.click(await screen.findByTestId('accept-all'));
    await waitFor(() => {
      expect(work.state.shapes?.get(1)?.[0]?.review).toBe('accepted');
    });
    await userEvent.click(screen.getByTestId('annotation-quality'));
    expect(await screen.findByTestId('annotation-quality-result')).toHaveTextContent('กรอบเล็กมาก: 1');
  });

  it('does not edit a read-only Project', async () => {
    const work = workBridge(
      fakeWork({
        classes: [{ id: 1, name: 'กุ้ง', color: '#39E6B0' }],
        images: [{ id: 1, width: 200, height: 100, class_id: null }],
      }),
    );
    installBridge(undefined, undefined, undefined, work);
    render(
      <AnnotationView
        project={openProject({ task: 'detection', read_only: true, read_only_reason: 'licence' })}
      />,
    );
    await screen.findByTestId('shape-surface');
    expect(screen.getByTestId('tool-box')).toBeDisabled();
    const svg = await surface();
    fireEvent.pointerDown(svg, { clientX: 20, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 80, clientY: 60, pointerId: 1 });
    expect(screen.queryAllByTestId('shape-box')).toHaveLength(0);
    expect(work.state.calls.some((c) => c.method === 'annotation.saveShapes')).toBe(false);
  });
});
