/**
 * What the user is told for every licence state and error (BT-04.01.02).
 * Codes follow 07-SHARED/api-contracts/error-codes.json (BT-LIC) and the engine host (BT-ENG).
 */
import type { ForgeError, LicenseState, LicenseStatus } from '../../../shared/ipc';

export const LINKS = {
  register: 'https://www.biotensor.tech/account/register/',
  forgot: 'https://www.biotensor.tech/account/forgot/',
  contactSales: 'https://www.biotensor.tech/contact/',
} as const;

export type Tone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

export interface StateMessage {
  tone: Tone;
  /** Short text for the status bar. */
  short: string;
  title: string;
  body: string;
}

const DAY_MS = 86_400_000;

export function daysUntil(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.ceil((t - now.getTime()) / DAY_MS));
}

export function formatDate(iso: string | null): string {
  if (!iso) return '-';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '-';
  return new Date(t).toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric' });
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '-';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '-';
  return new Date(t).toLocaleString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const STATE_MESSAGES: Record<Exclude<LicenseState, 'grace'>, StateMessage> = {
  not_activated: {
    tone: 'neutral',
    short: 'ยังไม่ได้เปิดใช้งาน',
    title: 'เปิดใช้งาน Vision Forge บนเครื่องนี้',
    body: 'เข้าสู่ระบบด้วยบัญชี BIOTENSOR แล้วเลือก License หรือเริ่มทดลองใช้ Lite 90 วัน ต้องเชื่อมต่ออินเทอร์เน็ตครั้งแรกเท่านั้น',
  },
  active: {
    tone: 'success',
    short: 'ใช้งานได้',
    title: 'สิทธิ์ใช้งานถูกต้อง',
    body: 'ใช้งานได้ทั้งออนไลน์และออฟไลน์ โปรแกรมจะตรวจสอบสิทธิ์กับ Server เดือนละครั้งเมื่อเชื่อมต่ออินเทอร์เน็ต',
  },
  expired: {
    tone: 'warning',
    short: 'หมดอายุ (อ่านอย่างเดียว)',
    title: 'สิทธิ์ใช้งานหมดอายุ',
    body: 'ยังเปิด Project และไฟล์ที่ Export ไว้ได้แบบอ่านอย่างเดียว แต่ Train หรือ Export ใหม่ไม่ได้ ต่ออายุหรือติดต่อฝ่ายขาย แล้วกด "ตรวจสอบอีกครั้ง"',
  },
  revoked: {
    tone: 'danger',
    short: 'ถูกระงับ',
    title: 'License ถูกระงับหรือเพิกถอน',
    body: 'เครื่องนี้ใช้ License เดิมไม่ได้แล้ว ติดต่อผู้ดูแลบัญชีขององค์กร หรือเข้าสู่ระบบเพื่อเลือก License อื่น',
  },
  invalid: {
    tone: 'danger',
    short: 'ข้อมูลสิทธิ์ไม่ถูกต้อง',
    title: 'ข้อมูลสิทธิ์บนเครื่องนี้เสียหายหรือถูกแก้ไข',
    body: 'ตรวจสอบลายเซ็นของสิทธิ์ใช้งานไม่ผ่าน เข้าสู่ระบบแล้วเปิดใช้งานใหม่อีกครั้ง',
  },
  clock_suspect: {
    tone: 'danger',
    short: 'เวลาเครื่องไม่ถูกต้อง',
    title: 'เวลาของเครื่องถูกตั้งย้อนหลัง',
    body: 'ตั้งวันและเวลาของเครื่องให้ถูกต้อง เชื่อมต่ออินเทอร์เน็ต แล้วกด "ตรวจสอบอีกครั้ง"',
  },
  device_changed: {
    tone: 'warning',
    short: 'ต้องยืนยันเครื่อง',
    title: 'Hardware ของเครื่องเปลี่ยนไป',
    body: 'เชื่อมต่ออินเทอร์เน็ตแล้วกด "ตรวจสอบอีกครั้ง" เพื่อให้ Server ยืนยันว่าเป็นเครื่องเดิม',
  },
};

export function stateMessage(status: LicenseStatus, now: Date = new Date()): StateMessage {
  if (!status.configured) {
    return {
      tone: 'danger',
      short: 'ยังไม่ได้ตั้งค่า',
      title: 'โปรแกรมรุ่นนี้ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์',
      body: 'ไม่พบกุญแจสาธารณะสำหรับตรวจสอบสิทธิ์ใช้งานในรุ่นนี้ จึงเปิดใช้งานไม่ได้ ติดต่อ BIOTENSOR เพื่อรับตัวติดตั้งที่ถูกต้อง',
    };
  }
  if (status.state === 'grace') {
    const days = daysUntil(status.expires_at, now);
    return {
      tone: 'warning',
      short: days === null ? 'ต้องเชื่อมต่อ' : `ต้องเชื่อมต่อภายใน ${String(days)} วัน`,
      title: 'ถึงรอบตรวจสอบสิทธิ์แล้ว',
      body:
        days === null
          ? 'เชื่อมต่ออินเทอร์เน็ตเพื่อตรวจสอบสิทธิ์ ระหว่างนี้ยังใช้งานได้ตามปกติ'
          : `เชื่อมต่ออินเทอร์เน็ตภายใน ${String(days)} วัน ระหว่างนี้ยังใช้งานได้ตามปกติ`,
    };
  }
  return STATE_MESSAGES[status.state];
}

const ERROR_MESSAGES: Record<string, string> = {
  'BT-LIC-0429': 'ลองหลายครั้งเกินไป รอสักครู่แล้วลองใหม่',
  'BT-LIC-1401': 'กรุณาเข้าสู่ระบบอีกครั้ง',
  'BT-LIC-1402': 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  'BT-LIC-1403': 'ยังไม่ได้ยืนยันอีเมล เปิดลิงก์ยืนยันในอีเมลที่ได้รับก่อน',
  'BT-LIC-1404': 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้',
  'BT-LIC-1406': 'ตรวจสอบเครื่องนี้ไม่ผ่าน เปิดใช้งานใหม่อีกครั้ง',
  'BT-LIC-1407': 'คำขอหมดอายุ ตรวจสอบเวลาของเครื่องแล้วลองใหม่',
  'BT-LIC-1408': 'บัญชีถูกล็อกชั่วคราวเพราะใส่รหัสผ่านผิดหลายครั้ง',
  'BT-LIC-4402': 'License นี้ไม่ได้ครอบคลุม Vision Forge',
  'BT-LIC-4403': 'องค์กรหรือเครื่องนี้ใช้สิทธิ์ทดลองไปแล้ว ติดต่อฝ่ายขายเพื่อซื้อ License',
  'BT-LIC-4405': 'License ถูกระงับหรือเพิกถอน ติดต่อผู้ดูแลบัญชีขององค์กร',
  'BT-LIC-4409': 'จำนวนเครื่องที่เปิดใช้งานครบแล้ว ยกเลิกการเปิดใช้งานบนเครื่องเดิมก่อน',
  'BT-LIC-4410': 'License หมดอายุแล้ว ต่ออายุหรือติดต่อฝ่ายขาย',
  'BT-LIC-4411': 'ย้ายเครื่องครบจำนวนครั้งที่อนุญาตในรอบนี้แล้ว ติดต่อฝ่ายสนับสนุน',
  'BT-LIC-4412': 'การเปิดใช้งานบนเครื่องนี้สิ้นสุดแล้ว เปิดใช้งานใหม่อีกครั้ง',
  'BT-LIC-4413': 'เครื่องนี้ไม่ตรงกับการเปิดใช้งานเดิม',
  'BT-LIC-5503': 'License Server ไม่พร้อมให้บริการชั่วคราว ลองใหม่ภายหลัง',
  'BT-LIC-5510': 'License Server ยังไม่พร้อมออกสิทธิ์ ติดต่อฝ่ายสนับสนุน',
  'BT-ENG-0001': 'เริ่ม AI Engine ไม่สำเร็จ ปิดแล้วเปิดโปรแกรมใหม่',
  'BT-ENG-0002': 'AI Engine ไม่ตอบสนอง ลองใหม่อีกครั้ง',
  'BT-ENG-0003': 'AI Engine หยุดทำงาน ลองใหม่อีกครั้ง',
  'BT-ENG-0400': 'คำขอไม่ถูกต้อง',
  'BT-ENG-1001': 'เชื่อมต่อ License Server ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่ สิทธิ์เดิมบนเครื่องยังใช้ได้ตามปกติ',
  'BT-ENG-1002': 'โปรแกรมรุ่นนี้ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์',
  'BT-ENG-1004': 'ข้อมูลสิทธิ์บนเครื่องนี้เสียหาย เปิดใช้งานใหม่อีกครั้ง',
};

export function errorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-1003') {
    if (error.allowed === 0) return 'สิทธิ์ใช้งานปัจจุบันยังใช้ Workflow ไม่ได้';
    return `Workflow นี้ใช้ AI Node ${String(error.used ?? '?')} ตัว สิทธิ์ใช้งานปัจจุบันอนุญาต ${String(error.allowed ?? '?')} ตัว (ไม่นับ Input / Output)`;
  }
  return ERROR_MESSAGES[error.code] ?? `เกิดข้อผิดพลาด (${error.code})`;
}

const TERM_LABELS: Record<string, string> = { trial: 'ทดลองใช้', annual: 'รายปี', lifetime: 'ตลอดอายุ' };
const STATUS_LABELS: Record<string, string> = {
  active: 'ใช้งานได้',
  not_started: 'ยังไม่เริ่ม (เริ่มนับเมื่อเปิดใช้งาน)',
  pending: 'รอดำเนินการ',
  suspended: 'ถูกระงับ',
  revoked: 'ถูกเพิกถอน',
  expired: 'หมดอายุ',
};

export function editionLabel(edition: string | null): string {
  if (!edition) return '-';
  return edition.charAt(0).toUpperCase() + edition.slice(1); // display only, never used for access
}

export const termLabel = (term: string | null): string => (term ? (TERM_LABELS[term] ?? term) : '-');
export const statusLabel = (s: string): string => STATUS_LABELS[s] ?? s;
