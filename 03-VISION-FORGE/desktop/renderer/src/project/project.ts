/**
 * Create Project (BT-04.01.04): task options, name checks and messages.
 * The name rules repeat the engine host's (bt_forge_host/project_service.py) so the user sees a problem while
 * typing; the engine still decides. A Project name is also its folder name.
 */
import type { ForgeError, LicenseStatus, ProjectTask } from '../../../shared/ipc';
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
