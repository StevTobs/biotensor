/**
 * Create Project (BT-04.01.04): task options, name checks and messages.
 * The name rules repeat the engine host's (bt_forge_host/project_service.py) so the user sees a problem while
 * typing; the engine still decides. A Project name is also its folder name.
 */
import type { ForgeError, LicenseStatus, ProjectTask, ReadOnlyReason } from '../../../shared/ipc';
import { can } from '../license/LicenseContext';
import { errorMessage } from '../license/messages';

export const NAME_MAX = 80;

export interface TaskOption {
  task: ProjectTask;
  feature: string;
  label: string;
  description: string;
}

export const TASK_OPTIONS: readonly TaskOption[] = [
  {
    task: 'classification',
    feature: 'forge.task.classification',
    label: 'Classification',
    description: 'จัดภาพทั้งภาพเข้าหมวด เช่น ปกติ / ผิดปกติ',
  },
  {
    task: 'detection',
    feature: 'forge.task.detection',
    label: 'Object Detection',
    description: 'หาตำแหน่งวัตถุในภาพด้วยกรอบสี่เหลี่ยม และนับจำนวน',
  },
  {
    task: 'instance-segmentation',
    feature: 'forge.task.segmentation',
    label: 'Instance Segmentation',
    description: 'ระบายขอบเขตวัตถุแต่ละชิ้นตามรูปร่างจริง เพื่อวัดพื้นที่หรือขนาด',
  },
];

export const taskLabel = (task: ProjectTask): string =>
  TASK_OPTIONS.find((o) => o.task === task)?.label ?? task;

export const isTaskIncluded = (status: LicenseStatus | null | undefined, option: TaskOption): boolean =>
  can(status ?? null, option.feature);

const FORBIDDEN_CHARS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);
const isForbidden = (c: string): boolean => {
  const code = c.charCodeAt(0);
  return code < 32 || code === 127 || FORBIDDEN_CHARS.has(c);
};
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const NAME_PROBLEMS: Record<string, string> = {
  empty: 'ใส่ชื่อ Project',
  too_long: `ชื่อยาวได้ไม่เกิน ${String(NAME_MAX)} ตัวอักษร`,
  forbidden_character: 'ชื่อใช้ตัวอักษร < > : " / \\ | ? * ไม่ได้',
  trailing_dot: 'ชื่อลงท้ายด้วยจุดไม่ได้',
  reserved: 'ชื่อนี้ Windows สงวนไว้ ใช้ชื่ออื่น',
};

/** Returns a message when the name cannot be used, or null when it looks fine. */
export function nameProblem(raw: string): string | null {
  const name = raw.normalize('NFC').trim();
  let reason: string | null = null;
  if (!name) reason = 'empty';
  else if (Array.from(name).length > NAME_MAX)
    reason = 'too_long'; // code points, as the engine counts
  else if (Array.from(name).some(isForbidden)) reason = 'forbidden_character';
  else if (name.endsWith('.')) reason = 'trailing_dot';
  else if (RESERVED.test((name.split('.')[0] ?? '').trim())) reason = 'reserved';
  return reason ? (NAME_PROBLEMS[reason] ?? null) : null;
}

const PROJECT_ERRORS: Record<string, string> = {
  'BT-ENG-2002': 'มีโฟลเดอร์หรือไฟล์ชื่อนี้อยู่แล้วในตำแหน่งที่เลือก ใช้ชื่ออื่นหรือเลือกตำแหน่งอื่น',
  'BT-ENG-2003': 'เขียนไฟล์ในตำแหน่งนี้ไม่ได้ เลือกโฟลเดอร์อื่นที่มีสิทธิ์เขียน',
  'BT-ENG-2004': 'พื้นที่ดิสก์ไม่พอ ต้องมีพื้นที่ว่างอย่างน้อย 200 MB',
  'BT-ENG-2005': 'ตำแหน่งที่เก็บลึกเกินไป เลือกโฟลเดอร์ที่ใกล้ราก Drive กว่านี้ หรือใช้ชื่อที่สั้นลง',
  'BT-ENG-2006': 'สิทธิ์ใช้งานของคุณไม่รวมงานประเภทนี้',
  'BT-ENG-2007': 'สิทธิ์ใช้งานตอนนี้สร้าง Project ใหม่ไม่ได้ (อ่านอย่างเดียว)',
  'BT-ENG-2008': 'สร้าง Project ไม่สำเร็จ ลองใหม่อีกครั้ง',
  'BT-ENG-0400': 'คำขอไม่ถูกต้อง เลือกตำแหน่งที่เก็บใหม่แล้วลองอีกครั้ง',
};

export function projectErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2001') return NAME_PROBLEMS[error.reason ?? ''] ?? 'ชื่อ Project ใช้ไม่ได้';
  return PROJECT_ERRORS[error.code] ?? errorMessage(error);
}

/** Path shown before creating; the separator follows the chosen folder. */
export function previewPath(location: string, name: string): string {
  const sep = location.includes('\\') ? '\\' : '/';
  const base = location.endsWith(sep) ? location.slice(0, -1) : location;
  return `${base}${sep}${name.normalize('NFC').trim()}`;
}

// ---------------------------------------------------------------- Open Project (BT-04.01.05)

const OPEN_ERRORS: Record<string, string> = {
  'BT-ENG-2003': 'ไม่พบโฟลเดอร์ Project นี้แล้ว อาจถูกย้าย ลบ หรืออยู่บน Drive ที่ถอดออก',
  'BT-ENG-2007': 'สิทธิ์ใช้งานตอนนี้เปิด Project ไม่ได้',
  'BT-ENG-2009': 'โฟลเดอร์นี้ไม่ใช่ Project ของ Vision Forge เลือกโฟลเดอร์ที่มีไฟล์ project.db',
  'BT-ENG-2011': 'ไฟล์ Project เสียหาย เปิดไม่ได้ ใช้ไฟล์สำรองถ้ามี หรือติดต่อฝ่ายสนับสนุน',
};

export function openErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2010')
    return error.same_computer === false
      ? 'Project นี้เปิดอยู่บนเครื่องอื่น (โฟลเดอร์ที่ใช้ร่วมกัน) ปิดที่เครื่องนั้นก่อน'
      : 'Project นี้เปิดอยู่ในโปรแกรม Vision Forge อีกหน้าต่างหนึ่ง ปิดที่นั่นก่อน';
  return OPEN_ERRORS[error.code] ?? projectErrorMessage(error);
}

const READ_ONLY_REASONS: Record<ReadOnlyReason, string> = {
  licence: 'สิทธิ์ใช้งานหมดอายุ: เปิดดูได้แต่แก้ไขไม่ได้ ต่ออายุเพื่อทำงานต่อ',
  newer_schema: 'Project นี้สร้างจาก Vision Forge รุ่นที่ใหม่กว่า: เปิดดูได้แต่แก้ไขไม่ได้ อัปเดตโปรแกรมเพื่อแก้ไข',
  folder_read_only: 'โฟลเดอร์นี้เขียนไม่ได้ (เช่น Drive แบบอ่านอย่างเดียว): เปิดดูได้แต่แก้ไขไม่ได้',
};

export const readOnlyMessage = (reason: ReadOnlyReason | null): string =>
  reason ? READ_ONLY_REASONS[reason] : 'เปิดแบบอ่านอย่างเดียว';

// ---------------------------------------------------------------- Project Settings (BT-04.01.07)

const SETTINGS_ERRORS: Record<string, string> = {
  'BT-ENG-2004': 'พื้นที่ดิสก์เต็ม บันทึกไม่ได้ ลบไฟล์ที่ไม่ใช้แล้วลองอีกครั้ง',
  'BT-ENG-2006': 'สิทธิ์ใช้งานของคุณไม่รวมงานประเภทนี้',
  'BT-ENG-2007': 'สิทธิ์ใช้งานตอนนี้แก้ไข Project ไม่ได้',
  'BT-ENG-2008': 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง',
  'BT-ENG-2011': 'ไฟล์ Project เสียหาย บันทึกไม่ได้ ใช้ไฟล์สำรองถ้ามี หรือติดต่อฝ่ายสนับสนุน',
  'BT-ENG-2012': 'เปลี่ยนประเภทงานไม่ได้ เพราะ Project มี Annotation หรือผล Training แล้ว',
  'BT-ENG-2013': 'ยังไม่ได้เปิด Project',
  'BT-ENG-0400': 'คำขอไม่ถูกต้อง ลองอีกครั้ง',
};

export function settingsErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2014') return readOnlyMessage(error.read_only_reason ?? null);
  if (error.code === 'BT-ENG-2001') return NAME_PROBLEMS[error.reason ?? ''] ?? 'ชื่อ Project ใช้ไม่ได้';
  return SETTINGS_ERRORS[error.code] ?? errorMessage(error);
}

/** 1536 -> "1.5 KB" (1 KB = 1024 bytes, as Windows Explorer shows). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toLocaleString('th-TH', { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${units[unit] ?? 'B'}`;
}
