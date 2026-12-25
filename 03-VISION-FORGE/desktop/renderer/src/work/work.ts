/**
 * Shared helpers for the Dataset, Annotation, Training, Evaluation and Export pages: calling the engine host,
 * following background jobs, and Thai / English messages for its error codes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ForgeError, ForgeResult, JobInfo, WorkMethod, WorkMethods } from '../../../shared/ipc';
import { settingsErrorMessage } from '../project/project';
import { t } from '../i18n';
import { CAPABILITY_GROUPS } from '../license/capabilities';

/**
 * BT-04.01.10 Auto Save: every change is written to the Project database by the engine host as it happens
 * (one transaction per action), so there is no Save button. The status bar shows when the last change was saved.
 */
const SAVING_METHODS: ReadonlySet<WorkMethod> = new Set<WorkMethod>([
  'class.create',
  'class.update',
  'class.delete',
  'annotation.setLabel',
  'dataset.remove',
  'history.undo',
  'history.redo',
]);
const savedListeners = new Set<(at: Date) => void>();
export function markSaved(at = new Date()): void {
  for (const l of savedListeners) l(at);
}
export function useLastSaved(): Date | null {
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    savedListeners.add(setAt);
    return () => {
      savedListeners.delete(setAt);
    };
  }, []);
  return at;
}

export async function call<M extends WorkMethod>(
  method: M,
  params: WorkMethods[M]['params'],
): Promise<ForgeResult<WorkMethods[M]['result']>> {
  const bridge = window.forge?.work;
  if (!bridge) return { ok: false, error: { code: 'BT-ENG-0400', message: 'no bridge' } };
  const res = await bridge.call(method, params);
  if (res.ok && SAVING_METHODS.has(method)) markSaved();
  return res;
}

const JOB_POLL_MS = 600;

/**
 * Loads data with `load` (memoised with useCallback) and again after reload(). The previous value stays
 * visible while new data loads. Pages are keyed by the open Project, so nothing leaks between Projects.
 */
export function useLoad<T>(load: () => Promise<ForgeResult<T>>): {
  value: T | null;
  error: ForgeError | null;
  reload: () => void;
} {
  const [state, setState] = useState<{ value: T | null; error: ForgeError | null }>({
    value: null,
    error: null,
  });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void load().then((res) => {
      if (cancelled) return;
      setState((prev) =>
        res.ok ? { value: res.value, error: null } : { value: prev.value, error: res.error },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [load, version]);
  const reload = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);
  return { ...state, reload };
}

/** Follows a background job until it ends. Returns the latest state (null before the first answer). */
export function useJob<R = unknown>(
  jobId: string | null,
  onDone?: (job: JobInfo<R>) => void,
): JobInfo<R> | null {
  const [state, setState] = useState<{ id: string; job: JobInfo<R> } | null>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      const res = await call('job.get', { id: jobId });
      if (stopped) return;
      const job: JobInfo<R> = res.ok
        ? (res.value as JobInfo<R>)
        : {
            id: jobId,
            kind: 'import',
            status: 'failed',
            progress: 0,
            detail: {},
            result: null,
            error: res.error,
          };
      setState({ id: jobId, job });
      if (job.status === 'running') timer = setTimeout(() => void poll(), JOB_POLL_MS);
      else done.current?.(job);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);
  return state && state.id === jobId ? state.job : null;
}

/** Messages per error code, chosen in the current language when read. */
function workErrors(code: string): string | undefined {
  const m: Record<string, [string, string]> = {
    'BT-ENG-2101': ['ชื่อ Class ใช้ไม่ได้ (1–100 ตัวอักษร)', 'Invalid Class name (1–100 characters)'],
    'BT-ENG-2102': ['มี Class ชื่อนี้อยู่แล้ว', 'A Class with this name already exists'],
    'BT-ENG-2103': ['ไม่พบ Class นี้ อาจถูกลบไปแล้ว', 'Class not found. It may have been deleted.'],
    'BT-ENG-2104': [
      'งานประเภทนี้ยังติดป้ายกำกับไม่ได้ในรุ่นนี้ (ตอนนี้รองรับ Classification)',
      'This task type cannot be labeled in this version yet (Classification is supported now)',
    ],
    'BT-ENG-2105': ['ไม่พบรูปภาพนี้ใน Dataset', 'This image was not found in the Dataset'],
    'BT-ENG-2106': [
      'กำลังนำเข้ารูปภาพอยู่ รอให้เสร็จก่อน',
      'Images are being imported. Wait until the import finishes.',
    ],
    'BT-ENG-2107': [
      'ไม่พบไฟล์รูปภาพที่รองรับ (JPG, PNG, BMP, WEBP, TIFF)',
      'No supported image files found (JPG, PNG, BMP, WEBP, TIFF)',
    ],
    'BT-ENG-2201': [
      'AI Engine ยังไม่ได้ติดตั้งบนเครื่องนี้ จึงยัง Train ไม่ได้',
      'The AI Engine is not installed on this computer, so Training is not available yet',
    ],
    'BT-ENG-2203': [
      'มีการ Train ที่กำลังทำงานอยู่ รอให้เสร็จหรือหยุดก่อน',
      'A Training run is already in progress. Wait for it to finish or stop it first.',
    ],
    'BT-ENG-2204': ['ไม่พบโมเดลหรือไฟล์ของโมเดลนี้', 'The model or its files were not found'],
    'BT-ENG-2206': ['ไม่พบงานนี้ (อาจเริ่มโปรแกรมใหม่แล้ว)', 'This job was not found (the app may have restarted)'],
    'BT-ENG-2301': [
      'รอให้งานที่กำลังทำอยู่ (นำเข้ารูป, Train หรือ Export) เสร็จก่อน แล้วค่อยสำรองข้อมูล',
      'Wait for the running job (image import, Training or Export) to finish before backing up',
    ],
    'BT-ENG-2302': [
      'พื้นที่ว่างในโฟลเดอร์ปลายทางไม่พอสำหรับไฟล์สำรอง',
      'Not enough free space in the destination folder for the backup file',
    ],
    'BT-ENG-2303': [
      'ใช้โฟลเดอร์นี้เก็บไฟล์สำรองไม่ได้ (ไม่มีอยู่, เขียนไม่ได้ หรืออยู่ในโฟลเดอร์ Project) เลือกโฟลเดอร์อื่น',
      'This folder cannot be used for backups (it does not exist, is not writable or is inside the Project folder). Choose another folder.',
    ],
    'BT-ENG-2304': [
      'สร้างไฟล์สำรองไม่สำเร็จ ไม่มีไฟล์ค้างไว้ ลองอีกครั้งหรือเลือกโฟลเดอร์อื่น',
      'Could not create the backup file. No partial file was left. Try again or choose another folder.',
    ],
    // B-03: converting to ONNX FP32 and packaging for Vision Runtime (engine codes inside BT-ENG-2205)
    'BT-ENG-4102': [
      'เครื่องมือแปลงโมเดลเป็น ONNX ไม่ครบบนเครื่องนี้ ติดตั้ง AI Engine ใหม่จากหน้า Home',
      'The ONNX conversion tools are missing on this computer. Reinstall the AI Engine from Home.',
    ],
    'BT-ENG-4103': [
      'แปลงโมเดลนี้เป็น ONNX ไม่สำเร็จ ไม่มีไฟล์ถูกบันทึก',
      'This model could not be converted to ONNX. Nothing was saved.',
    ],
    'BT-ENG-4104': [
      'โมเดลนี้ใช้กับ Vision Runtime (ONNX) ไม่ได้ ไม่มีไฟล์ถูกบันทึก',
      'This model cannot be used with Vision Runtime (ONNX). Nothing was saved.',
    ],
    'BT-ENG-4106': [
      'โมเดล ONNX ให้ผลไม่ตรงกับโมเดลเดิมบนรูปของ Project จึงไม่บันทึกแพ็กเกจ (ป้องกันผลผิดใน Vision Runtime)',
      'The ONNX model did not give the same results as the original on pictures of this Project, so no package was saved (to prevent wrong results in Vision Runtime).',
    ],
    'BT-ENG-4108': [
      'แพ็กเกจที่สร้างไม่ผ่านการตรวจแบบเดียวกับ Vision Runtime จึงลบทิ้ง ลองอีกครั้ง',
      'The package failed the same checks Vision Runtime runs, so it was removed. Try again.',
    ],
    'BT-ENG-2209': [
      'สิทธิ์ใช้งานรุ่นนี้ยังสร้างแพ็กเกจ Vision Runtime ไม่ได้ (รูปแบบแพ็กเกจยังไม่รองรับรุ่น Education) ติดต่อฝ่ายขาย',
      'This edition cannot create Vision Runtime packages yet (the package format does not support Education). Contact Sales.',
    ],
    'BT-ENG-2208': [
      'งานนี้ไม่เสร็จเพราะโปรแกรมปิดระหว่างทำงาน ผลที่ยังไม่เสร็จไม่ถูกบันทึก เริ่มงานนี้ใหม่ได้',
      'This job did not finish because the app closed while it was running. No partial result was kept. You can start it again.',
    ],
    'BT-ENG-2207': [
      'การ Train ครั้งนี้ถูกขัดจังหวะเพราะโปรแกรมหรือเครื่องปิดไม่ปกติ เริ่ม Train ใหม่ได้',
      'This Training run was interrupted because the app or computer shut down unexpectedly. You can start Training again.',
    ],
    'BT-ENG-2305': [
      'ไฟล์นี้ไม่ใช่ไฟล์ Project ของ Vision Forge ที่ใช้ได้ (เสียหาย, ถูกแก้ไข หรือมาจากโปรแกรมรุ่นใหม่กว่า)',
      'This file is not a usable Vision Forge Project file (damaged, modified or from a newer version)',
    ],
    'BT-ENG-2306': [
      'นำเข้า Project ไม่สำเร็จ ไม่มีไฟล์ค้าง ลองอีกครั้งหรือเลือกโฟลเดอร์อื่น',
      'Could not import the Project. No partial files were left. Try again or choose another folder.',
    ],
    'BT-ENG-2401': [
      'โปรแกรมรุ่นนี้ (รุ่นนักพัฒนา) ติดตั้ง AI Engine เองไม่ได้',
      'This build (developer build) cannot install the AI Engine by itself',
    ],
    'BT-ENG-2402': [
      'รอให้งานที่กำลังทำ (Train หรือการติดตั้ง) เสร็จก่อน',
      'Wait for the running job (Training or installation) to finish first',
    ],
    'BT-ENG-2404': [
      'พื้นที่ดิสก์ไม่พอสำหรับ AI Engine (ต้องว่างประมาณ 7 GB เมื่อมี GPU NVIDIA หรือ 2 GB แบบ CPU)',
      'Not enough disk space for the AI Engine (about 7 GB free with an NVIDIA GPU, or 2 GB for CPU)',
    ],
    'BT-ENG-2405': [
      'ชุดติดตั้งออฟไลน์ใช้ไม่ได้ (ไฟล์ไม่ครบ ถูกแก้ไข หรือเป็นของรุ่นอื่น) ขอชุดใหม่จากทีม IT หรือ BIOTENSOR แล้วคัดลอกทั้งโฟลเดอร์อีกครั้ง',
      'The offline pack cannot be used (missing or changed files, or made for another version). Get a new pack from your IT team or BIOTENSOR and copy the whole folder again.',
    ],
    'BT-ENG-2122': [
      'โมเดลนี้ Train มาสำหรับ Project คนละประเภท',
      'This model was trained for another kind of Project',
    ],
    'BT-ENG-2123': ['ไม่มีรูปที่ต้องติดป้ายแล้ว', 'There are no pictures left to label'],
    'BT-ENG-2124': [
      'Auto Label กำลังทำงานอยู่ รอให้เสร็จก่อน',
      'Auto Label is already running. Wait for it to finish.',
    ],
    'BT-ENG-3002': ['ข้อมูลไม่พอสำหรับ Train', 'Not enough data for Training'],
    'BT-ENG-3003': ['มีรูปภาพที่อ่านไม่ได้ใน Dataset', 'The Dataset contains images that cannot be read'],
    'BT-ENG-3004': ['ยังไม่ได้ติดตั้งน้ำหนักโมเดลตั้งต้น (Pretrained)', 'Pretrained model weights are not installed'],
    'BT-ENG-3005': [
      'ไฟล์น้ำหนักโมเดลตั้งต้นไม่ตรงกับที่ตรวจสอบไว้ จึงไม่ถูกใช้',
      'The pretrained weights file does not match its checksum, so it was not used',
    ],
    'BT-ENG-3006': [
      'หน่วยความจำ (GPU หรือ RAM) ไม่พอแม้ลด Batch แล้ว ลองปิดโปรแกรมอื่น ใช้โมเดลที่เล็กกว่า หรือลดขนาดภาพ',
      'Not enough memory (GPU or RAM) even with a smaller Batch. Close other programs, use a smaller model or a smaller image size.',
    ],
    'BT-ENG-3007': ['ไม่พบ GPU ที่ใช้ได้ เลือก CPU แทน', 'No usable GPU found. Choose CPU instead.'],
    'BT-ENG-3008': ['บันทึกโมเดลไม่ได้ (ดิสก์อาจเต็ม)', 'Could not save the model (the disk may be full)'],
    'BT-ENG-3009': [
      'หยุดก่อนจบ Epoch แรก จึงยังไม่มีโมเดล',
      'Stopped before the first Epoch finished, so there is no model',
    ],
    'BT-ENG-3010': [
      'AI Engine หยุดทำงานโดยไม่คาดคิด ลองอีกครั้ง',
      'The AI Engine stopped unexpectedly. Try again.',
    ],
  };
  const pair = m[code];
  return pair ? t(pair[0], pair[1]) : undefined;
}

export function workErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2202') {
    // Classification learns to tell classes apart (2 or more); Detection / Segmentation learn objects (1 is enough).
    const shapes = error.task !== undefined && error.task !== 'classification';
    if (error.reason === 'classes') {
      if (shapes)
        return t(
          'ยังไม่มีวัตถุที่วาดไว้ วาดกรอบหรือ Polygon รอบวัตถุอย่างน้อย 1 Class ก่อน Train',
          'No objects drawn yet. Draw boxes or polygons around objects of at least 1 Class before Training',
        );
      const need = error.min_classes ?? 2;
      return t(
        `ต้องติดป้ายรูปอย่างน้อย ${String(need)} Class ก่อน Train (ตอนนี้มี ${String(error.found ?? 0)})`,
        `Label images in at least ${String(need)} Classes before Training (now ${String(error.found ?? 0)})`,
      );
    }
    if (error.reason === 'per_class') {
      const n = String(error.min_per_class ?? 3);
      const names = (error.classes ?? []).join(', ');
      return shapes
        ? t(
            `ทุก Class ที่วาดไว้ต้องมีวัตถุในอย่างน้อย ${n} รูป (ยังไม่พอ: ${names})`,
            `Every Class you drew needs objects in at least ${n} images (not enough: ${names})`,
          )
        : t(
            `ทุก Class ต้องมีรูปที่ติดป้ายแล้วอย่างน้อย ${n} รูป (ยังไม่พอ: ${names})`,
            `Every Class needs at least ${n} labeled images (not enough: ${names})`,
          );
    }
    if (error.reason === 'nothing_annotated')
      return shapes
        ? t(
            'ยังไม่มีวัตถุที่วาดไว้ จึงบันทึกเวอร์ชันไม่ได้ วาดกรอบหรือ Polygon ก่อน',
            'Nothing is drawn yet, so there is no version to save. Draw boxes or polygons first',
          )
        : t(
            'ยังไม่มีรูปที่ติดป้าย จึงบันทึกเวอร์ชันไม่ได้ ติดป้ายรูปก่อน',
            'No image is labeled yet, so there is no version to save. Label images first',
          );
    if (error.reason === 'import_running')
      return t('รอให้นำเข้ารูปภาพเสร็จก่อน', 'Wait for the image import to finish');
    if (error.reason === 'split')
      return t(
        'รูปยังน้อยเกินไปจนแบ่งชุด Train / Validation ไม่ได้ เพิ่มรูปที่ติดป้ายหรือวาดวัตถุแล้ว',
        'Too few images to make both a Training and a Validation set. Add more labeled images',
      );
    if (error.reason === 'version')
      return t('ไม่พบ Dataset Version ที่เลือก', 'The chosen Dataset Version was not found');
    if (error.reason === 'not_resumable')
      return t(
        'การ Train นี้ทำต่อไม่ได้ (จบแล้วหรือไม่มีจุดบันทึก) เริ่ม Train ใหม่แทน',
        'This Training run cannot be resumed (it finished or has no checkpoint). Start a new one instead',
      );
    return t('ข้อมูลยังไม่พร้อมสำหรับ Train', 'The data is not ready for Training');
  }
  if (error.code === 'BT-ENG-2201' && error.reason === 'pretrained_missing')
    return t(
      'เครื่องนี้ยังไม่มีน้ำหนักโมเดลตั้งต้น (Pretrained) ของโมเดลที่เลือก เลือกโมเดลที่ไม่มีป้าย "ไม่มีน้ำหนักตั้งต้น"',
      'The pretrained weights of the chosen model are not on this computer. Choose a model without the "No pretrained weights" badge',
    );
  if (error.code === 'BT-ENG-2205') {
    const inner = error.engine_code ? workErrors(error.engine_code) : undefined;
    return (
      inner ??
      t(
        `AI Engine ทำงานไม่สำเร็จ (${error.engine_code ?? error.code})`,
        `The AI Engine failed (${error.engine_code ?? error.code})`,
      )
    );
  }
  if (error.code === 'BT-ENG-2125')
    return error.reason === 'task'
      ? t(
          'AI สำเร็จรูป (COCO) ใช้ได้กับ Project แบบ Detection เท่านั้น',
          'The ready-made AI (COCO) works with Detection Projects only',
        )
      : t(
          'ไม่มีชื่อ Class ที่ตรงกับวัตถุที่ COCO รู้จัก ตั้งชื่อ Class เป็นชื่อวัตถุ เช่น car, person, dog, bottle',
          'No Class name matches an object COCO knows. Name Classes after the object, e.g. car, person, dog, bottle',
        );
  if (error.code === 'BT-ENG-2126') {
    if (error.reason === 'network')
      return t(
        'ดาวน์โหลดโมเดล COCO ไม่สำเร็จ ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่',
        'Could not download the COCO model. Check the internet connection and try again.',
      );
    if (error.reason === 'checksum')
      return t(
        'ไฟล์โมเดล COCO ที่ดาวน์โหลดไม่ตรงกับที่รับรองไว้ จึงไม่ถูกใช้ ลองใหม่อีกครั้ง',
        'The downloaded COCO model does not match the pinned file and was not used. Try again.',
      );
    if (error.reason === 'space')
      return t('บันทึกโมเดล COCO ไม่ได้ (ดิสก์อาจเต็ม)', 'Could not save the COCO model (the disk may be full)');
    return t('รุ่นนี้ไม่มี AI สำเร็จรูป (COCO)', 'This build has no ready-made AI (COCO)');
  }
  if (error.code === 'BT-ENG-2403') {
    if (error.reason === 'network')
      return t(
        'ดาวน์โหลด AI Engine ไม่สำเร็จ ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วลองอีกครั้ง (ไม่มีไฟล์ค้าง)',
        'Could not download the AI Engine. Check the internet connection and try again (no partial files were left).',
      );
    if (error.reason === 'weights')
      return t(
        'ไฟล์น้ำหนักโมเดลตั้งต้นที่ดาวน์โหลดมาไม่ตรงกับที่ตรวจสอบไว้ จึงไม่ถูกใช้',
        'The downloaded pretrained weights do not match their checksum, so they were not used',
      );
    if (error.reason === 'space')
      return t(
        'เขียนไฟล์ AI Engine ไม่ได้ (ดิสก์อาจเต็ม)',
        'Could not write the AI Engine files (the disk may be full)',
      );
    return t(
      'ติดตั้ง AI Engine ไม่สำเร็จ ลองอีกครั้ง (ไม่มีไฟล์ค้าง)',
      'Could not install the AI Engine. Try again (no partial files were left).',
    );
  }
  if (error.code === 'BT-ENG-2006' && error.feature?.startsWith('forge.export'))
    return t('สิทธิ์ใช้งานของคุณไม่รวมการ Export รูปแบบนี้', 'Your License does not include this Export format');
  // B-08: a feature the engine refused (not a task type): name it in user terms
  if (error.code === 'BT-ENG-2006' && error.feature && !error.feature.startsWith('forge.task.')) {
    const label = CAPABILITY_GROUPS.flatMap((g) => g.items).find((i) => i.key === error.feature)?.label;
    return label
      ? t(`สิทธิ์ใช้งานของคุณไม่รวม "${label}"`, `Your License does not include "${label}"`)
      : t('สิทธิ์ใช้งานของคุณไม่รวมฟีเจอร์นี้', 'Your License does not include this feature');
  }
  // A JSON-RPC error without a BIOTENSOR code (e.g. RPC--32602) is the host's internal answer: no code for users.
  if (error.code.startsWith('RPC-'))
    return error.code === 'RPC--32602'
      ? t(
          'AI Engine ไม่รับข้อมูลนี้ เพราะข้อมูลไม่ถูกต้อง',
          'The AI Engine did not accept this data because it is not valid.',
        )
      : t('AI Engine ทำคำขอนี้ไม่สำเร็จ ลองอีกครั้ง', 'The AI Engine could not complete this request. Try again.');
  return workErrors(error.code) ?? settingsErrorMessage(error);
}

export const percent = (v: number | null | undefined, digits = 1): string =>
  v === null || v === undefined || !Number.isFinite(v) ? '-' : `${(v * 100).toFixed(digits)}%`;

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '-';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return t(`${String(s)} วินาที`, `${String(s)} s`);
  const m = Math.floor(s / 60);
  if (m < 60) return t(`${String(m)} นาที ${String(s % 60)} วินาที`, `${String(m)} min ${String(s % 60)} s`);
  return t(
    `${String(Math.floor(m / 60))} ชม. ${String(m % 60)} นาที`,
    `${String(Math.floor(m / 60))} h ${String(m % 60)} min`,
  );
}
