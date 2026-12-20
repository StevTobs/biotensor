import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { annotationHrefFor, imageFromHash, pageNumbers } from '../../renderer/src/annotate/ImagePager';
import { AnnotationView } from '../../renderer/src/views/AnnotationView';
import { fakeWork, installBridge, openProject, removeBridge, workBridge } from '../helpers/bridge';

// 450 pictures: more than one page of 200 (TEST DATA)
const images = Array.from({ length: 450 }, (_, i) => ({
  id: i + 1,
  width: 200,
  height: 100,
  class_id: null,
  shapes: 0,
}));

beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(removeBridge);

function setup(task: 'classification' | 'detection') {
  const work = workBridge(fakeWork({ classes: [{ id: 1, name: 'กุ้ง', color: '#39E6B0' }], images }));
  installBridge(undefined, undefined, undefined, work);
  render(<AnnotationView project={openProject({ task })} />);
  return work;
}

const listCalls = (work: ReturnType<typeof workBridge>) =>
  work.state.calls
    .filter((c) => c.method === 'dataset.list')
    .map((c) => (c.params as { offset: number }).offset);

describe('pageNumbers', () => {
  it('shows first, last and the pictures around the current one', () => {
    expect(pageNumbers(0, 10)).toEqual([0, 1, 2, null, 9]);
    expect(pageNumbers(5, 12291)).toEqual([0, null, 3, 4, 5, 6, 7, null, 12290]);
    expect(pageNumbers(3, 12291)).toEqual([0, 1, 2, 3, 4, 5, null, 12290]); // a gap of one shows the number
    expect(pageNumbers(0, 1)).toEqual([0]);
    expect(pageNumbers(0, 0)).toEqual([]);
  });
});

describe.each(['classification', 'detection'] as const)('Annotation pager (%s)', (task) => {
  it('reaches pictures past the first 200 by number', async () => {
    const work = setup(task);
    expect(await screen.findByText('รูปที่ 1 จาก 450')).toBeTruthy();
    fireEvent.change(await screen.findByTestId('pager-input'), { target: { value: '301' } });
    fireEvent.click(await screen.findByTestId('pager-go'));
    expect(await screen.findByText('รูปที่ 301 จาก 450')).toBeTruthy();
    await waitFor(() => {
      expect(listCalls(work)).toContain(200); // the page holding picture 301 was read
    });
    // the picture renders once its page of the list is read (Detection: after the counter)
    expect((await screen.findByAltText('รูปที่ 301')).getAttribute('src')).toContain('/301?');
  });

  it('jumps with the number buttons and clamps a number past the end', async () => {
    setup(task);
    await screen.findByText('รูปที่ 1 จาก 450');
    fireEvent.click(await screen.findByTestId('pager-450'));
    expect(await screen.findByText('รูปที่ 450 จาก 450')).toBeTruthy();
    fireEvent.change(await screen.findByTestId('pager-input'), { target: { value: '99999' } });
    fireEvent.click(await screen.findByTestId('pager-go'));
    expect(await screen.findByText('รูปที่ 450 จาก 450')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('pager-1'));
    expect(await screen.findByText('รูปที่ 1 จาก 450')).toBeTruthy();
  });

  it('typing a number in the pager is not a class shortcut', async () => {
    const work = setup(task);
    await screen.findByText('รูปที่ 1 จาก 450');
    fireEvent.keyDown(await screen.findByTestId('pager-input'), { key: '1' });
    expect(work.state.calls.some((c) => c.method === 'annotation.setLabel')).toBe(false);
  });
});

describe('opening a picture from the Dataset page (BT-04.03)', () => {
  it('reads the picture id from the address', () => {
    expect(annotationHrefFor(301)).toBe('#/annotation?image=301');
    expect(imageFromHash('#/annotation?image=301')).toBe(301);
    expect(imageFromHash('#/annotation?x=1&image=7')).toBe(7);
    for (const bad of [
      '#/annotation',
      '#/annotation?image=',
      '#/annotation?image=0',
      '#/annotation?image=-3',
      '#/annotation?image=1e3',
      '#/annotation?image=12abc',
    ])
      expect(imageFromHash(bad)).toBeNull();
  });

  describe.each(['classification', 'detection'] as const)('%s', (task) => {
    afterEach(() => {
      window.history.replaceState(null, '', '#/');
    });

    it('opens the double-clicked picture, also when it is already labelled', async () => {
      window.history.replaceState(null, '', annotationHrefFor(301));
      const work = workBridge(
        fakeWork({
          classes: [{ id: 1, name: 'กุ้ง', color: '#39E6B0' }],
          // picture 301 is labelled: the classification Studio starts on unlabelled pictures only
          images: images.map((i) => (i.id === 301 ? { ...i, class_id: 1, shapes: 1 } : i)),
        }),
      );
      installBridge(undefined, undefined, undefined, work);
      render(<AnnotationView project={openProject({ task })} />);
      expect(await screen.findByText('รูปที่ 301 จาก 450')).toBeTruthy();
      // the picture renders once its page of the list is read (Detection: after the counter)
      expect((await screen.findByAltText('รูปที่ 301')).getAttribute('src')).toContain('/301?');
      expect(window.location.hash).toBe('#/annotation'); // coming back later does not jump again
      expect(work.state.calls.find((c) => c.method === 'dataset.position')?.params).toEqual({
        image_id: 301,
        filter: 'all',
      });
    });

    it('a picture that is gone is ignored', async () => {
      window.history.replaceState(null, '', annotationHrefFor(9999));
      setup(task);
      await waitFor(() => {
        expect(window.location.hash).toBe('#/annotation');
      });
      expect(await screen.findByText('รูปที่ 1 จาก 450')).toBeTruthy();
    });
  });
});
