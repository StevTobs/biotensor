/**
 * B-05: the "dataset not ready" (BT-ENG-2202) messages follow the Host's reason and the Project task.
 * Classification needs 2 classes; Detection / Segmentation need 1 (Host training.py, engine train/*.py).
 */
import { describe, expect, it } from 'vitest';
import type { ForgeError } from '../../shared/ipc';
import { workErrorMessage } from '../../renderer/src/work/work';

const e = (extra: Partial<ForgeError>): ForgeError => ({ code: 'BT-ENG-2202', message: 'x', ...extra });

describe('BT-ENG-2202 messages', () => {
  it('Classification: 0 or 1 class asks for 2, with the count', () => {
    for (const found of [0, 1]) {
      const text = workErrorMessage(e({ reason: 'classes', task: 'classification', min_classes: 2, found }));
      expect(text).toContain('อย่างน้อย 2 Class');
      expect(text).toContain(`ตอนนี้มี ${String(found)}`);
    }
  });

  it.each(['detection', 'instance-segmentation'])(
    '%s: no objects asks for 1 class of drawn objects',
    (task) => {
      const text = workErrorMessage(e({ reason: 'classes', task, min_classes: 1, found: 0 }));
      expect(text).toContain('อย่างน้อย 1 Class');
      expect(text).toContain('วาดกรอบหรือ Polygon');
      expect(text).not.toContain('2 Class');
      expect(text).not.toContain('ติดป้ายรูป');
    },
  );

  it('per_class speaks of labeled images or drawn objects by task', () => {
    const cls = workErrorMessage(
      e({ reason: 'per_class', task: 'classification', classes: ['dog'], min_per_class: 3 }),
    );
    expect(cls).toContain('รูปที่ติดป้ายแล้วอย่างน้อย 3 รูป');
    expect(cls).toContain('dog');
    const seg = workErrorMessage(
      e({ reason: 'per_class', task: 'instance-segmentation', classes: ['crack'], min_per_class: 3 }),
    );
    expect(seg).toContain('มีวัตถุในอย่างน้อย 3 รูป');
    expect(seg).toContain('crack');
  });

  it('saving a version with nothing annotated says what to do for the task (B-04)', () => {
    expect(workErrorMessage(e({ reason: 'nothing_annotated', task: 'detection' }))).toContain(
      'วาดกรอบหรือ Polygon',
    );
    expect(workErrorMessage(e({ reason: 'nothing_annotated', task: 'classification' }))).toContain(
      'ติดป้ายรูปก่อน',
    );
  });

  it('an older Host without the task still gets the Classification wording', () => {
    expect(workErrorMessage(e({ reason: 'classes' }))).toContain('อย่างน้อย 2 Class');
  });

  it('split / version / not_resumable have their own message; the stale "Detection in development" is gone', () => {
    const texts = ['split', 'version', 'not_resumable', 'task'].map((reason) =>
      workErrorMessage(e({ reason })),
    );
    expect(texts[0]).toContain('Validation');
    expect(texts[1]).toContain('Dataset Version');
    expect(texts[2]).toContain('ทำต่อไม่ได้');
    expect(texts.join(' ')).not.toContain('กำลังพัฒนา');
  });

  it('missing pretrained weights is not reported as a missing AI engine', () => {
    const text = workErrorMessage({ code: 'BT-ENG-2201', message: 'x', reason: 'pretrained_missing' });
    expect(text).toContain('น้ำหนักโมเดลตั้งต้น');
    expect(text).not.toContain('AI Engine ยังไม่ได้ติดตั้ง');
    expect(workErrorMessage({ code: 'BT-ENG-2201', message: 'x' })).toContain('AI Engine ยังไม่ได้ติดตั้ง');
  });
});
