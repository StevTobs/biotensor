/**
 * Create Project (BT-04.01.04): task options, name checks and messages.
 * The name rules repeat the engine host's (bt_forge_host/project_service.py) so the user sees a problem while
 * typing; the engine still decides. A Project name is also its folder name.
 */
import type { ForgeError, LicenseStatus, ProjectTask, ReadOnlyReason } from '../../../shared/ipc';
import { can } from '../license/LicenseContext';
import { errorMessage } from '../license/messages';
import { locale, t } from '../i18n';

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
    get description() {
      return t(
        'จัดภาพทั้งภาพเข้าหมวด เช่น ปกติ / ผิดปกติ',
        'Sorts each whole image into a category, such as normal / defective',
      );
    },
  },
  {
    task: 'detection',
    feature: 'forge.task.detection',
    label: 'Object Detection',
    get description() {
      return t(
        'หาตำแหน่งวัตถุในภาพด้วยกรอบสี่เหลี่ยม และนับจำนวน',
        'Finds objects in the image with bounding boxes and counts them',
      );
    },
  },
  {
    task: 'instance-segmentation',
    feature: 'forge.task.segmentation',
    label: 'Instance Segmentation',
    get description() {
      return t(
        'ระบายขอบเขตวัตถุแต่ละชิ้นตามรูปร่างจริง เพื่อวัดพื้นที่หรือขนาด',
        'Outlines each object along its actual shape to measure area or size',
      );
    },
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

const NAME_PROBLEMS = (): Record<string, string> => ({
  empty: t('ใส่ชื่อ Project', 'Enter a Project name'),
  too_long: t(
    `ชื่อยาวได้ไม่เกิน ${String(NAME_MAX)} ตัวอักษร`,
    `The name can be at most ${String(NAME_MAX)} characters`,
  ),
  forbidden_character: t('ชื่อใช้ตัวอักษร < > : " / \\ | ? * ไม่ได้', 'The name cannot contain < > : " / \\ | ? *'),
  trailing_dot: t('ชื่อลงท้ายด้วยจุดไม่ได้', 'The name cannot end with a period'),
  reserved: t('ชื่อนี้ Windows สงวนไว้ ใช้ชื่ออื่น', 'Windows reserves this name. Use another name'),
});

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
  return reason ? (NAME_PROBLEMS()[reason] ?? null) : null;
}

const PROJECT_ERRORS = (): Record<string, string> => ({
  'BT-ENG-2002': t(
    'มีโฟลเดอร์หรือไฟล์ชื่อนี้อยู่แล้วในตำแหน่งที่เลือก ใช้ชื่ออื่นหรือเลือกตำแหน่งอื่น',
    'A folder or file with this name already exists in the selected location. Use another name or location.',
  ),
  'BT-ENG-2003': t(
    'เขียนไฟล์ในตำแหน่งนี้ไม่ได้ เลือกโฟลเดอร์อื่นที่มีสิทธิ์เขียน',
    'Cannot write to this location. Choose a folder you have write access to.',
  ),
  'BT-ENG-2004': t(
    'พื้นที่ดิสก์ไม่พอ ต้องมีพื้นที่ว่างอย่างน้อย 200 MB',
    'Not enough disk space. At least 200 MB of free space is required.',
  ),
  'BT-ENG-2005': t(
    'ตำแหน่งที่เก็บลึกเกินไป เลือกโฟลเดอร์ที่ใกล้ราก Drive กว่านี้ หรือใช้ชื่อที่สั้นลง',
    'The location is nested too deeply. Choose a folder closer to the drive root, or use a shorter name.',
  ),
  'BT-ENG-2006': t('สิทธิ์ใช้งานของคุณไม่รวมงานประเภทนี้', 'Your License does not include this task type.'),
  'BT-ENG-2007': t(
    'สิทธิ์ใช้งานตอนนี้สร้าง Project ใหม่ไม่ได้ (อ่านอย่างเดียว)',
    'Your License cannot create new Projects right now (read-only).',
  ),
  'BT-ENG-2008': t('สร้าง Project ไม่สำเร็จ ลองใหม่อีกครั้ง', 'Could not create the Project. Try again.'),
  'BT-ENG-0400': t(
    'คำขอไม่ถูกต้อง เลือกตำแหน่งที่เก็บใหม่แล้วลองอีกครั้ง',
    'Invalid request. Choose the location again and retry.',
  ),
});

export function projectErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2001')
    return NAME_PROBLEMS()[error.reason ?? ''] ?? t('ชื่อ Project ใช้ไม่ได้', 'This Project name cannot be used');
  return PROJECT_ERRORS()[error.code] ?? errorMessage(error);
}

/** Path shown before creating; the separator follows the chosen folder. */
export function previewPath(location: string, name: string): string {
  const sep = location.includes('\\') ? '\\' : '/';
  const base = location.endsWith(sep) ? location.slice(0, -1) : location;
  return `${base}${sep}${name.normalize('NFC').trim()}`;
}

// ---------------------------------------------------------------- Open Project (BT-04.01.05)

const OPEN_ERRORS = (): Record<string, string> => ({
  'BT-ENG-2015': t(
    'ปรับ Project ให้ใช้กับโปรแกรมรุ่นนี้ไม่สำเร็จ Project ไม่ถูกแก้ไข ลองเพิ่มพื้นที่ดิสก์แล้วเปิดอีกครั้ง หรือติดต่อฝ่ายสนับสนุน',
    'The Project could not be upgraded for this version. It was not changed. Free some disk space and open it again, or contact support.',
  ),
  'BT-ENG-2003': t(
    'ไม่พบโฟลเดอร์ Project นี้แล้ว อาจถูกย้าย ลบ หรืออยู่บน Drive ที่ถอดออก',
    'This Project folder no longer exists. It may have been moved, deleted, or is on a removed drive.',
  ),
  'BT-ENG-2007': t('สิทธิ์ใช้งานตอนนี้เปิด Project ไม่ได้', 'Your License cannot open Projects right now.'),
  'BT-ENG-2009': t(
    'โฟลเดอร์นี้ไม่ใช่ Project ของ Vision Forge เลือกโฟลเดอร์ที่มีไฟล์ project.db',
    'This folder is not a Vision Forge Project. Choose a folder that contains project.db.',
  ),
  'BT-ENG-2011': t(
    'ไฟล์ Project เสียหาย เปิดไม่ได้ ใช้ไฟล์สำรองถ้ามี หรือติดต่อฝ่ายสนับสนุน',
    'The Project file is damaged and cannot be opened. Use a backup if you have one, or contact support.',
  ),
  'BT-ENG-2016': t(
    'ไม่มีสำเนาก่อนอัปเกรดที่รุ่นนี้เปิดได้ (หรือสำเนาเสียหาย) จึงย้อนกลับไม่ได้ อัปเดตโปรแกรมเป็นรุ่นใหม่เพื่อแก้ไข Project นี้',
    'There is no usable copy from before the upgrade, so the Project cannot go back. Update the app to edit this Project.',
  ),
  'BT-ENG-2004': t(
    'พื้นที่ดิสก์ไม่พอสำหรับอัปเกรด Project อย่างปลอดภัย ลบไฟล์ที่ไม่ใช้แล้วลองอีกครั้ง',
    'Not enough disk space to upgrade the Project safely. Free some space and try again.',
  ),
});

export function openErrorMessage(error: ForgeError): string {
  // B-06: the Project is not open anywhere, but another program (antivirus, backup, sync) holds its lock file
  if (error.code === 'BT-ENG-2010' && error.reason === 'file_busy')
    return t(
      'ไฟล์ของ Project ถูกโปรแกรมอื่นเปิดค้างอยู่ (เช่น โปรแกรมสแกนไวรัสหรือสำรองข้อมูล) รอสักครู่แล้วลองอีกครั้ง',
      'A file of this Project is held open by another program (for example antivirus or backup). Wait a moment and try again.',
    );
  if (error.code === 'BT-ENG-2010')
    return error.same_computer === false
      ? t(
          'Project นี้เปิดอยู่บนเครื่องอื่น (โฟลเดอร์ที่ใช้ร่วมกัน) ปิดที่เครื่องนั้นก่อน',
          'This Project is open on another computer (shared folder). Close it there first.',
        )
      : t(
          'Project นี้เปิดอยู่ในโปรแกรม Vision Forge อีกหน้าต่างหนึ่ง ปิดที่นั่นก่อน',
          'This Project is open in another Vision Forge window. Close it there first.',
        );
  return OPEN_ERRORS()[error.code] ?? projectErrorMessage(error);
}

const READ_ONLY_REASONS = (): Record<ReadOnlyReason, string> => ({
  licence: t(
    'สิทธิ์ใช้งานหมดอายุ: เปิดดูได้แต่แก้ไขไม่ได้ ต่ออายุเพื่อทำงานต่อ',
    'License expired: you can view but not edit. Renew to continue working.',
  ),
  newer_schema: t(
    'Project นี้สร้างจาก Vision Forge รุ่นที่ใหม่กว่า: เปิดดูได้แต่แก้ไขไม่ได้ อัปเดตโปรแกรมเพื่อแก้ไข',
    'This Project was created by a newer version of Vision Forge: you can view but not edit. Update the app to edit it.',
  ),
  folder_read_only: t(
    'โฟลเดอร์นี้เขียนไม่ได้ (เช่น Drive แบบอ่านอย่างเดียว): เปิดดูได้แต่แก้ไขไม่ได้',
    'This folder is not writable (for example, a read-only drive): you can view but not edit.',
  ),
});

export const readOnlyMessage = (reason: ReadOnlyReason | null): string =>
  reason ? READ_ONLY_REASONS()[reason] : t('เปิดแบบอ่านอย่างเดียว', 'Opened read-only');

// ---------------------------------------------------------------- Project Settings (BT-04.01.07)

const SETTINGS_ERRORS = (): Record<string, string> => ({
  'BT-ENG-2004': t(
    'พื้นที่ดิสก์เต็ม บันทึกไม่ได้ ลบไฟล์ที่ไม่ใช้แล้วลองอีกครั้ง',
    'The disk is full and changes cannot be saved. Delete unused files and try again.',
  ),
  'BT-ENG-2006': t('สิทธิ์ใช้งานของคุณไม่รวมงานประเภทนี้', 'Your License does not include this task type.'),
  'BT-ENG-2007': t('สิทธิ์ใช้งานตอนนี้แก้ไข Project ไม่ได้', 'Your License cannot edit Projects right now.'),
  'BT-ENG-2008': t('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง', 'Could not save. Try again.'),
  'BT-ENG-2011': t(
    'ไฟล์ Project เสียหาย บันทึกไม่ได้ ใช้ไฟล์สำรองถ้ามี หรือติดต่อฝ่ายสนับสนุน',
    'The Project file is damaged and cannot be saved. Use a backup if you have one, or contact support.',
  ),
  'BT-ENG-2012': t(
    'เปลี่ยนประเภทงานไม่ได้ เพราะ Project มี Annotation หรือผล Training แล้ว',
    'The task type cannot be changed because the Project already has Annotations or Training results.',
  ),
  'BT-ENG-2013': t('ยังไม่ได้เปิด Project', 'No Project is open.'),
  'BT-ENG-0400': t('คำขอไม่ถูกต้อง ลองอีกครั้ง', 'Invalid request. Try again.'),
});

export function settingsErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2014') return readOnlyMessage(error.read_only_reason ?? null);
  if (error.code === 'BT-ENG-2001')
    return NAME_PROBLEMS()[error.reason ?? ''] ?? t('ชื่อ Project ใช้ไม่ได้', 'This Project name cannot be used');
  return SETTINGS_ERRORS()[error.code] ?? errorMessage(error);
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
  return `${value.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${units[unit] ?? 'B'}`;
}
