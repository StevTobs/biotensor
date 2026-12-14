/**
 * Shared helpers for the Dataset, Annotation, Training, Evaluation and Export pages: calling the engine host,
 * following background jobs, and Thai messages for its error codes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ForgeError, ForgeResult, JobInfo, WorkMethod, WorkMethods } from '../../../shared/ipc';
import { settingsErrorMessage } from '../project/project';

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

const WORK_ERRORS: Record<string, string> = {
  'BT-ENG-2101': 'ชื่อ Class ใช้ไม่ได้ (1–100 ตัวอักษร)',
  'BT-ENG-2102': 'มี Class ชื่อนี้อยู่แล้ว',
  'BT-ENG-2103': 'ไม่พบ Class นี้ อาจถูกลบไปแล้ว',
  'BT-ENG-2104': 'งานประเภทนี้ยังติดป้ายกำกับไม่ได้ในรุ่นนี้ (ตอนนี้รองรับ Classification)',
  'BT-ENG-2105': 'ไม่พบรูปภาพนี้ใน Dataset',
  'BT-ENG-2106': 'กำลังนำเข้ารูปภาพอยู่ รอให้เสร็จก่อน',
  'BT-ENG-2107': 'ไม่พบไฟล์รูปภาพที่รองรับ (JPG, PNG, BMP, WEBP, TIFF)',
  'BT-ENG-2201': 'AI Engine ยังไม่ได้ติดตั้งบนเครื่องนี้ จึงยัง Train ไม่ได้',
  'BT-ENG-2203': 'มีการ Train ที่กำลังทำงานอยู่ รอให้เสร็จหรือหยุดก่อน',
  'BT-ENG-2204': 'ไม่พบโมเดลหรือไฟล์ของโมเดลนี้',
  'BT-ENG-2206': 'ไม่พบงานนี้ (อาจเริ่มโปรแกรมใหม่แล้ว)',
  'BT-ENG-2301': 'รอให้งานที่กำลังทำอยู่ (นำเข้ารูป, Train หรือ Export) เสร็จก่อน แล้วค่อยสำรองข้อมูล',
  'BT-ENG-2302': 'พื้นที่ว่างในโฟลเดอร์ปลายทางไม่พอสำหรับไฟล์สำรอง',
  'BT-ENG-2303': 'ใช้โฟลเดอร์นี้เก็บไฟล์สำรองไม่ได้ (ไม่มีอยู่, เขียนไม่ได้ หรืออยู่ในโฟลเดอร์ Project) เลือกโฟลเดอร์อื่น',
  'BT-ENG-2304': 'สร้างไฟล์สำรองไม่สำเร็จ ไม่มีไฟล์ค้างไว้ ลองอีกครั้งหรือเลือกโฟลเดอร์อื่น',
  'BT-ENG-2207': 'การ Train ครั้งนี้ถูกขัดจังหวะเพราะโปรแกรมหรือเครื่องปิดไม่ปกติ เริ่ม Train ใหม่ได้',
  'BT-ENG-2305': 'ไฟล์นี้ไม่ใช่ไฟล์ Project ของ Vision Forge ที่ใช้ได้ (เสียหาย, ถูกแก้ไข หรือมาจากโปรแกรมรุ่นใหม่กว่า)',
  'BT-ENG-2306': 'นำเข้า Project ไม่สำเร็จ ไม่มีไฟล์ค้าง ลองอีกครั้งหรือเลือกโฟลเดอร์อื่น',
  'BT-ENG-2401': 'โปรแกรมรุ่นนี้ (รุ่นนักพัฒนา) ติดตั้ง AI Engine เองไม่ได้',
  'BT-ENG-2402': 'รอให้งานที่กำลังทำ (Train หรือการติดตั้ง) เสร็จก่อน',
  'BT-ENG-2404': 'พื้นที่ดิสก์ไม่พอสำหรับ AI Engine (ต้องว่างประมาณ 7 GB เมื่อมี GPU NVIDIA หรือ 2 GB แบบ CPU)',
  'BT-ENG-3002': 'ข้อมูลไม่พอสำหรับ Train',
  'BT-ENG-3003': 'มีรูปภาพที่อ่านไม่ได้ใน Dataset',
  'BT-ENG-3004': 'ยังไม่ได้ติดตั้งน้ำหนักโมเดลตั้งต้น (Pretrained)',
  'BT-ENG-3005': 'ไฟล์น้ำหนักโมเดลตั้งต้นไม่ตรงกับที่ตรวจสอบไว้ จึงไม่ถูกใช้',
  'BT-ENG-3006': 'หน่วยความจำ GPU ไม่พอแม้ลด Batch แล้ว ลองใช้ CPU หรือโมเดลที่เล็กกว่า',
  'BT-ENG-3007': 'ไม่พบ GPU ที่ใช้ได้ เลือก CPU แทน',
  'BT-ENG-3008': 'บันทึกโมเดลไม่ได้ (ดิสก์อาจเต็ม)',
  'BT-ENG-3009': 'หยุดก่อนจบ Epoch แรก จึงยังไม่มีโมเดล',
  'BT-ENG-3010': 'AI Engine หยุดทำงานโดยไม่คาดคิด ลองอีกครั้ง',
};

export function workErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2202') {
    if (error.reason === 'classes') return 'ต้องติดป้ายรูปอย่างน้อย 2 Class ก่อน Train';
    if (error.reason === 'per_class')
      return `ทุก Class ต้องมีรูปที่ติดป้ายแล้วอย่างน้อย ${String(error.min_per_class ?? 3)} รูป (ยังไม่พอ: ${(error.classes ?? []).join(', ')})`;
    if (error.reason === 'import_running') return 'รอให้นำเข้ารูปภาพเสร็จก่อน';
    if (error.reason === 'task') return 'รุ่นนี้ Train ได้เฉพาะ Project แบบ Classification (Detection กำลังพัฒนา)';
    return 'ข้อมูลยังไม่พร้อมสำหรับ Train';
  }
  if (error.code === 'BT-ENG-2205') {
    const inner = error.engine_code ? WORK_ERRORS[error.engine_code] : undefined;
    return inner ?? `AI Engine ทำงานไม่สำเร็จ (${error.engine_code ?? error.code})`;
  }
  if (error.code === 'BT-ENG-2403') {
    if (error.reason === 'network')
      return 'ดาวน์โหลด AI Engine ไม่สำเร็จ ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วลองอีกครั้ง (ไม่มีไฟล์ค้าง)';
    if (error.reason === 'weights') return 'ไฟล์น้ำหนักโมเดลตั้งต้นที่ดาวน์โหลดมาไม่ตรงกับที่ตรวจสอบไว้ จึงไม่ถูกใช้';
    if (error.reason === 'space') return 'เขียนไฟล์ AI Engine ไม่ได้ (ดิสก์อาจเต็ม)';
    return 'ติดตั้ง AI Engine ไม่สำเร็จ ลองอีกครั้ง (ไม่มีไฟล์ค้าง)';
  }
  if (error.code === 'BT-ENG-2006' && error.feature?.startsWith('forge.export'))
    return 'สิทธิ์ใช้งานของคุณไม่รวมการ Export รูปแบบนี้';
  return WORK_ERRORS[error.code] ?? settingsErrorMessage(error);
}

export const percent = (v: number | null | undefined, digits = 1): string =>
  v === null || v === undefined || !Number.isFinite(v) ? '-' : `${(v * 100).toFixed(digits)}%`;

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '-';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${String(s)} วินาที`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m)} นาที ${String(s % 60)} วินาที`;
  return `${String(Math.floor(m / 60))} ชม. ${String(m % 60)} นาที`;
}
