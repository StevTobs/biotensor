/**
 * What the user is told for every licence state and error (BT-04.01.02).
 * Codes follow 07-SHARED/api-contracts/error-codes.json (BT-LIC) and the engine host (BT-ENG).
 */
import type { ForgeError, LicenseState, LicenseStatus } from '../../../shared/ipc';
import { locale, t } from '../i18n';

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

/** States whose signed lease is on this computer: a missing licence end date there means the licence has none. */
const LEASE_STATES: readonly LicenseState[] = ['active', 'grace', 'expired'];

/**
 * L-3: the licence end date exactly as the License Server issued it (never worked out here, so a 7-day trial is
 * shown as 7 days): the date, days left while it can be used, "expired" once it has passed, and "not known" when
 * there is no lease on this computer (not activated, unreadable, revoked ...).
 */
export function expiryText(status: LicenseStatus, now: Date = new Date()): string {
  const iso = status.license_expires_at;
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!iso || Number.isNaN(at)) {
    return iso || !LEASE_STATES.includes(status.state)
      ? t(
          'ยังไม่มีวันหมดอายุจาก License Server (จะแสดงหลังเปิดใช้งาน)',
          'No expiry date from the License Server yet (shown after activation)',
        )
      : t('License ไม่มีวันหมดอายุ', 'License does not expire');
  }
  const date = formatDate(iso);
  if (status.state === 'expired' || at <= now.getTime())
    return t(`License หมดอายุแล้วเมื่อ ${date}`, `License expired on ${date}`);
  const days = daysUntil(iso, now);
  if (!status.usable || days === null) return t(`License หมดอายุ ${date}`, `License expires ${date}`);
  return days <= 1 && at - now.getTime() < DAY_MS
    ? t(`License หมดอายุ ${date} (วันนี้)`, `License expires ${date} (today)`)
    : t(
        `License หมดอายุ ${date} (อีก ${String(days)} วัน)`,
        `License expires ${date} (${String(days)} days left)`,
      );
}

export function formatDate(iso: string | null): string {
  if (!iso) return '-';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '-';
  return new Date(t).toLocaleDateString(locale(), { year: 'numeric', month: 'long', day: 'numeric' });
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '-';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '-';
  return new Date(t).toLocaleString(locale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const STATE_MESSAGES = (): Record<Exclude<LicenseState, 'grace'>, StateMessage> => ({
  not_activated: {
    tone: 'neutral',
    short: t('ยังไม่ได้เปิดใช้งาน', 'Not activated'),
    title: t('เปิดใช้งาน Vision Forge บนเครื่องนี้', 'Activate Vision Forge on this computer'),
    body: t(
      'เข้าสู่ระบบด้วยบัญชี BIOTENSOR แล้วเลือก License หรือเริ่มทดลองใช้ Lite (ระยะทดลองกำหนดโดย License Server) ต้องเชื่อมต่ออินเทอร์เน็ตครั้งแรกเท่านั้น',
      'Sign in with your BIOTENSOR account, then choose a License or start a Lite trial (the trial length is set by the License Server). An internet connection is needed only the first time.',
    ),
  },
  active: {
    tone: 'success',
    short: t('ใช้งานได้', 'Active'),
    title: t('สิทธิ์ใช้งานถูกต้อง', 'License is valid'),
    body: t(
      'ใช้งานได้ทั้งออนไลน์และออฟไลน์ โปรแกรมจะตรวจสอบสิทธิ์กับ Server เดือนละครั้งเมื่อเชื่อมต่ออินเทอร์เน็ต',
      'Works online and offline. The app checks the License with the server once a month when connected to the internet.',
    ),
  },
  expired: {
    tone: 'warning',
    short: t('หมดอายุ (อ่านอย่างเดียว)', 'Expired (read-only)'),
    title: t('สิทธิ์ใช้งานหมดอายุ', 'License expired'),
    body: t(
      'ยังเปิด Project และไฟล์ที่ Export ไว้ได้แบบอ่านอย่างเดียว แต่ Train หรือ Export ใหม่ไม่ได้ ต่ออายุหรือติดต่อฝ่ายขาย แล้วกด "ตรวจสอบอีกครั้ง"',
      'You can still open Projects and exported files read-only, but you cannot Train or Export. Renew or contact sales, then click "Check again".',
    ),
  },
  revoked: {
    tone: 'danger',
    short: t('ถูกระงับ', 'Suspended'),
    title: t('License ถูกระงับหรือเพิกถอน', 'License suspended or revoked'),
    body: t(
      'เครื่องนี้ใช้ License เดิมไม่ได้แล้ว ติดต่อผู้ดูแลบัญชีขององค์กร หรือเข้าสู่ระบบเพื่อเลือก License อื่น',
      "This computer can no longer use this License. Contact your organization's account administrator, or sign in to choose another License.",
    ),
  },
  invalid: {
    tone: 'danger',
    short: t('ข้อมูลสิทธิ์ไม่ถูกต้อง', 'Invalid License data'),
    title: t('ข้อมูลสิทธิ์บนเครื่องนี้เสียหายหรือถูกแก้ไข', 'License data on this computer is damaged or modified'),
    body: t(
      'ตรวจสอบลายเซ็นของสิทธิ์ใช้งานไม่ผ่าน เข้าสู่ระบบแล้วเปิดใช้งานใหม่อีกครั้ง',
      'The License signature check failed. Sign in and activate again.',
    ),
  },
  clock_suspect: {
    tone: 'danger',
    short: t('เวลาเครื่องไม่ถูกต้อง', 'System clock incorrect'),
    title: t('เวลาของเครื่องถูกตั้งย้อนหลัง', 'The system clock was set back'),
    body: t(
      'ตั้งวันและเวลาของเครื่องให้ถูกต้อง เชื่อมต่ออินเทอร์เน็ต แล้วกด "ตรวจสอบอีกครั้ง"',
      'Set the correct date and time, connect to the internet, then click "Check again".',
    ),
  },
  device_changed: {
    tone: 'warning',
    short: t('ต้องยืนยันเครื่อง', 'Device verification needed'),
    title: t('Hardware ของเครื่องเปลี่ยนไป', 'Computer hardware has changed'),
    body: t(
      'เชื่อมต่ออินเทอร์เน็ตแล้วกด "ตรวจสอบอีกครั้ง" เพื่อให้ Server ยืนยันว่าเป็นเครื่องเดิม',
      'Connect to the internet and click "Check again" so the server can confirm this is the same computer.',
    ),
  },
});

export function stateMessage(status: LicenseStatus, now: Date = new Date()): StateMessage {
  // B-18: the licence file on this computer cannot be read (damaged, cut short, or made by another Windows account)
  if (status.state === 'invalid' && status.reason?.startsWith('store_unreadable')) {
    return {
      tone: 'danger',
      short: t('อ่านข้อมูลสิทธิ์ไม่ได้', 'License data unreadable'),
      title: t('อ่านไฟล์สิทธิ์ใช้งานบนเครื่องนี้ไม่ได้', 'The License file on this computer cannot be read'),
      body: t(
        'ไฟล์อาจเสียหาย ถูกตัดกลางทาง หรือสร้างโดยบัญชี Windows อื่น เข้าสู่ระบบแล้วเปิดใช้งานใหม่ ไฟล์เดิมจะถูกแทนที่เมื่อเปิดใช้งานสำเร็จเท่านั้น ถ้าแจ้งว่าที่นั่งเต็ม ให้ผู้ดูแลบัญชีขององค์กรรีเซ็ตเครื่องนี้ก่อน',
        "The file may be damaged, cut short, or made by another Windows account. Sign in and activate again; the old file is replaced only when activation succeeds. If you are told all seats are in use, ask your organization's account administrator to reset this computer first.",
      ),
    };
  }
  if (!status.configured) {
    return {
      tone: 'danger',
      short: t('ยังไม่ได้ตั้งค่า', 'Not configured'),
      title: t('โปรแกรมรุ่นนี้ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์', 'License checking is not configured in this build'),
      body: t(
        'ไม่พบกุญแจสาธารณะสำหรับตรวจสอบสิทธิ์ใช้งานในรุ่นนี้ จึงเปิดใช้งานไม่ได้ ติดต่อ BIOTENSOR เพื่อรับตัวติดตั้งที่ถูกต้อง',
        'This build has no public key for License checks, so it cannot be activated. Contact BIOTENSOR for the correct installer.',
      ),
    };
  }
  if (status.state === 'grace') {
    const days = daysUntil(status.expires_at, now);
    return {
      tone: 'warning',
      short:
        days === null
          ? t('ต้องเชื่อมต่อ', 'Connection needed')
          : t(`ต้องเชื่อมต่อภายใน ${String(days)} วัน`, `Connect within ${String(days)} days`),
      title: t('ถึงรอบตรวจสอบสิทธิ์แล้ว', 'License check is due'),
      body:
        days === null
          ? t(
              'เชื่อมต่ออินเทอร์เน็ตเพื่อตรวจสอบสิทธิ์ ระหว่างนี้ยังใช้งานได้ตามปกติ',
              'Connect to the internet to check the License. You can keep working as usual in the meantime.',
            )
          : t(
              `เชื่อมต่ออินเทอร์เน็ตภายใน ${String(days)} วัน ระหว่างนี้ยังใช้งานได้ตามปกติ`,
              `Connect to the internet within ${String(days)} days. You can keep working as usual in the meantime.`,
            ),
    };
  }
  return STATE_MESSAGES()[status.state];
}

const ERROR_MESSAGES = (): Record<string, string> => ({
  'BT-LIC-0429': t('ลองหลายครั้งเกินไป รอสักครู่แล้วลองใหม่', 'Too many attempts. Wait a moment and try again.'),
  'BT-LIC-1401': t('กรุณาเข้าสู่ระบบอีกครั้ง', 'Please sign in again.'),
  'BT-LIC-1402': t('อีเมลหรือรหัสผ่านไม่ถูกต้อง', 'Incorrect email or password.'),
  'BT-LIC-1403': t(
    'ยังไม่ได้ยืนยันอีเมล เปิดลิงก์ยืนยันในอีเมลที่ได้รับก่อน',
    'Your email is not verified yet. Open the verification link in the email you received first.',
  ),
  'BT-LIC-1404': t('บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้', 'This account is not allowed to do this.'),
  'BT-LIC-1406': t(
    'ตรวจสอบเครื่องนี้ไม่ผ่าน เปิดใช้งานใหม่อีกครั้ง',
    'This computer could not be verified. Activate again.',
  ),
  'BT-LIC-1407': t(
    'คำขอหมดอายุ ตรวจสอบเวลาของเครื่องแล้วลองใหม่',
    'The request has expired. Check the system clock and try again.',
  ),
  'BT-LIC-1408': t(
    'บัญชีถูกล็อกชั่วคราวเพราะใส่รหัสผ่านผิดหลายครั้ง',
    'The account is temporarily locked after too many wrong passwords.',
  ),
  'BT-LIC-4402': t('License นี้ไม่ได้ครอบคลุม Vision Forge', 'This License does not cover Vision Forge.'),
  'BT-LIC-4403': t(
    'องค์กรหรือเครื่องนี้ใช้สิทธิ์ทดลองไปแล้ว ติดต่อฝ่ายขายเพื่อซื้อ License',
    'This organization or computer has already used a trial. Contact sales to buy a License.',
  ),
  'BT-LIC-4405': t(
    'License ถูกระงับหรือเพิกถอน ติดต่อผู้ดูแลบัญชีขององค์กร',
    "The License is suspended or revoked. Contact your organization's account administrator.",
  ),
  'BT-LIC-4409': t(
    'จำนวนเครื่องที่เปิดใช้งานครบแล้ว ยกเลิกการเปิดใช้งานบนเครื่องเดิมก่อน',
    'All activations are in use. Deactivate on another computer first.',
  ),
  'BT-LIC-4410': t(
    'License หมดอายุแล้ว ต่ออายุหรือติดต่อฝ่ายขาย',
    'The License has expired. Renew or contact sales.',
  ),
  'BT-LIC-4411': t(
    'ย้ายเครื่องครบจำนวนครั้งที่อนุญาตในรอบนี้แล้ว ติดต่อฝ่ายสนับสนุน',
    'The device transfer limit for this period has been reached. Contact support.',
  ),
  'BT-LIC-4412': t(
    'การเปิดใช้งานบนเครื่องนี้สิ้นสุดแล้ว เปิดใช้งานใหม่อีกครั้ง',
    'Activation on this computer has ended. Activate again.',
  ),
  'BT-LIC-4413': t('เครื่องนี้ไม่ตรงกับการเปิดใช้งานเดิม', 'This computer does not match the original activation.'),
  'BT-LIC-5503': t(
    'License Server ไม่พร้อมให้บริการชั่วคราว ลองใหม่ภายหลัง',
    'The License Server is temporarily unavailable. Try again later.',
  ),
  'BT-LIC-5510': t(
    'License Server ยังไม่พร้อมออกสิทธิ์ ติดต่อฝ่ายสนับสนุน',
    'The License Server cannot issue Licenses yet. Contact support.',
  ),
  'BT-ENG-0001': t(
    'เริ่ม AI Engine ไม่สำเร็จ ปิดแล้วเปิดโปรแกรมใหม่',
    'The AI Engine failed to start. Close and reopen the app.',
  ),
  'BT-ENG-0002': t('AI Engine ไม่ตอบสนอง ลองใหม่อีกครั้ง', 'The AI Engine is not responding. Try again.'),
  'BT-ENG-0003': t('AI Engine หยุดทำงาน ลองใหม่อีกครั้ง', 'The AI Engine stopped. Try again.'),
  'BT-ENG-0400': t('คำขอไม่ถูกต้อง', 'Invalid request.'),
  'BT-ENG-1001': t(
    'เชื่อมต่อ License Server ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่ สิทธิ์เดิมบนเครื่องยังใช้ได้ตามปกติ',
    'Cannot connect to the License Server. Check your internet connection and try again. Your existing License on this computer still works.',
  ),
  'BT-ENG-1002': t('โปรแกรมรุ่นนี้ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์', 'License checking is not configured in this build.'),
  'BT-ENG-1004': t(
    'ข้อมูลสิทธิ์บนเครื่องนี้เสียหาย เปิดใช้งานใหม่อีกครั้ง',
    'License data on this computer is damaged. Activate again.',
  ),
  // B-06: license.dat stayed open in another program (antivirus, backup or sync) for longer than the host waits
  'BT-ENG-1005': t(
    'ไฟล์สิทธิ์ใช้งานบนเครื่องนี้ถูกโปรแกรมอื่นเปิดค้างอยู่ (เช่น โปรแกรมสแกนไวรัสหรือสำรองข้อมูล) รอสักครู่แล้วลองอีกครั้ง',
    'The License file on this computer is held open by another program (for example antivirus or backup). Wait a moment and try again.',
  ),
});

export function errorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-1003') {
    if (error.allowed === 0)
      return t('สิทธิ์ใช้งานปัจจุบันยังใช้ Workflow ไม่ได้', 'Your current License does not include Workflow.');
    return t(
      `Workflow นี้ใช้ AI Node ${String(error.used ?? '?')} ตัว สิทธิ์ใช้งานปัจจุบันอนุญาต ${String(error.allowed ?? '?')} ตัว (ไม่นับ Input / Output)`,
      `This Workflow uses ${String(error.used ?? '?')} AI Nodes. Your current License allows ${String(error.allowed ?? '?')} (Input / Output not counted).`,
    );
  }
  return (
    ERROR_MESSAGES()[error.code] ?? t(`เกิดข้อผิดพลาด (${error.code})`, `An error occurred (${error.code})`)
  );
}

const TERM_LABELS = (): Record<string, string> => ({
  trial: t('ทดลองใช้', 'Trial'),
  annual: t('รายปี', 'Annual'),
  lifetime: t('ตลอดอายุ', 'Lifetime'),
  fixed: t('เพื่อการศึกษา (กำหนดวันสิ้นสุด)', 'Education (fixed end date)'),
});
const STATUS_LABELS = (): Record<string, string> => ({
  active: t('ใช้งานได้', 'Active'),
  not_started: t('ยังไม่เริ่ม (เริ่มนับเมื่อเปิดใช้งาน)', 'Not started (starts on activation)'),
  pending: t('รอดำเนินการ', 'Pending'),
  suspended: t('ถูกระงับ', 'Suspended'),
  revoked: t('ถูกเพิกถอน', 'Revoked'),
  expired: t('หมดอายุ', 'Expired'),
});

/** Education edition (owner 2026-12-16): shown to the user only, never used to allow or block anything. */
export function educationNotice(edition: string | null): string | null {
  if (edition !== 'education') return null;
  return t(
    'License เพื่อการศึกษา ใช้เรียนและฝึกอบรมเท่านั้น ห้ามใช้เชิงพาณิชย์',
    'Education License: for learning and training only, not for commercial use',
  );
}

export function editionLabel(edition: string | null): string {
  if (!edition) return '-';
  return edition.charAt(0).toUpperCase() + edition.slice(1); // display only, never used for access
}

export const termLabel = (term: string | null): string => (term ? (TERM_LABELS()[term] ?? term) : '-');
export const statusLabel = (s: string): string => STATUS_LABELS()[s] ?? s;
