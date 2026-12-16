// Browser client for the License Server (BT-03.01.50–51), same origin as the website.
// Contract: 07-SHARED/api-contracts/license-api.openapi.yaml · Guide: 02-LICENSE-MANAGER/docs/WEBSITE_INTEGRATION.md
// - Session: HttpOnly cookie "bt_session" set by the server; scripts never see it.
// - CSRF token: kept in memory and sessionStorage only (never localStorage), sent as X-CSRF-Token on non-GET.
// - Decide on the error `code`, never on the `title` text.

export const API_BASE = '/api/license/v1';
const CSRF_KEY = 'bt_csrf';

export type Text = { en: string; th: string };

export type ApiOk<T> = { ok: true; status: number; data: T };
export type ApiError = {
  ok: false;
  status: number;
  /** Problem `code`, or NETWORK (fetch threw) / NOT_DEPLOYED (no API behind this site) / HTTP_<status>. */
  code: string;
  detail?: string;
  requestId?: string;
  /** Seconds from Retry-After, when the server sent it. */
  retryAfter?: number;
};
export type ApiResult<T> = ApiOk<T> | ApiError;

export type WebSession = {
  csrf_token: string;
  user_id: string;
  email: string;
  name: string;
  email_verified: boolean;
  /** API 0.4.0+: E.164, null for accounts created before phone was collected. */
  phone?: string | null;
  line_id?: string | null;
};

export type License = {
  license_id: string;
  product: 'vision-forge' | 'vision-runtime';
  edition: 'lite' | 'professional' | 'enterprise' | 'education' | 'runtime-pro';
  /** API 0.7.0+: `fixed` = Education, end date set by BIOTENSOR staff. */
  term?: 'trial' | 'annual' | 'lifetime' | 'fixed';
  status:
    | 'pending'
    | 'not_started'
    | 'active'
    | 'suspended'
    | 'revoked'
    | 'expired';
  seats: number;
  seats_used: number;
  starts_at: string | null;
  expires_at: string | null;
  organization?: string;
};

export type Activation = {
  activation_id: string;
  license_id: string;
  seat_no: number;
  device_label?: string | null;
  app_product?: 'vision-forge' | 'vision-runtime';
  app_version?: string | null;
  activated_at?: string;
  last_refresh_at?: string | null;
  mine?: boolean;
};

export type Release = {
  product: 'vision-forge' | 'vision-runtime';
  version: string;
  released_at?: string | null;
  platforms?: string[];
  /** API 0.6.0+: one entry per installer file. */
  files?: { platform: string; name: string; size: number; sha256: string }[];
};

// ------------------------------------------------------------------ CSRF token

let csrfToken: string | null = null;

export function getCsrf(): string {
  // sessionStorage first: it holds the newest token for this tab (also after a reload).
  try {
    const stored = sessionStorage.getItem(CSRF_KEY);
    if (stored) csrfToken = stored;
  } catch {
    /* sessionStorage may be disabled; memory still works for this page. */
  }
  return csrfToken ?? '';
}

export function setCsrf(token: string | null): void {
  csrfToken = token;
  try {
    if (token) sessionStorage.setItem(CSRF_KEY, token);
    else sessionStorage.removeItem(CSRF_KEY);
  } catch {
    /* Ignore: memory copy is enough. */
  }
}

// ------------------------------------------------------------------ requests

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
};

export async function api<T = unknown>(
  path: string,
  options: RequestOptions = {},
  retried = false,
): Promise<ApiResult<T>> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = getCsrf();

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    return { ok: false, status: 0, code: 'NETWORK' };
  }

  const isJson = (response.headers.get('Content-Type') ?? '').includes('json');
  const data: unknown = isJson ? await response.json().catch(() => null) : null;

  if (response.ok)
    return { ok: true, status: response.status, data: data as T };

  const problem = (data ?? {}) as {
    code?: string;
    detail?: string;
    request_id?: string;
  };
  let code = problem.code;
  if (!code) {
    // No problem+json: the API is not behind this site (website-only deploy) or a proxy answered.
    if (response.status === 404 || response.status === 405)
      code = 'NOT_DEPLOYED';
    else if ([502, 503, 504].includes(response.status)) code = 'BT-LIC-5503';
    else code = `HTTP_${response.status}`;
  }
  const error: ApiError = {
    ok: false,
    status: response.status,
    code,
    detail: problem.detail,
    requestId: problem.request_id,
    retryAfter: parseRetryAfter(response.headers.get('Retry-After')),
  };

  // CSRF token missing or stale: fetch a fresh one once, then retry the same request once.
  if (code === 'BT-LIC-1405' && !retried) {
    const session = await api<WebSession>('/auth/session', {}, true);
    if (session.ok) {
      setCsrf(session.data.csrf_token);
      return api<T>(path, options, true);
    }
  }
  return error;
}

/** Current web session, or null when signed out. Refreshes the stored CSRF token. */
export async function loadSession(): Promise<ApiResult<WebSession>> {
  const result = await api<WebSession>('/auth/session');
  if (result.ok) setCsrf(result.data.csrf_token);
  else if (result.code === 'BT-LIC-1401') setCsrf(null);
  return result;
}

// ------------------------------------------------------------------ text and messages

export function lang(): 'en' | 'th' {
  return document.documentElement.lang === 'th' ? 'th' : 'en';
}

/** Put bilingual text in an element; the Layout language toggle keeps it in step. */
export function setText(element: Element, text: Text): void {
  const el = element as HTMLElement;
  el.setAttribute('data-i18n', '');
  el.dataset.en = text.en;
  el.dataset.th = text.th;
  el.textContent = text[lang()];
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: Text,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) setText(node, text);
  return node;
}

function waitText(seconds: number): Text {
  if (seconds >= 120) {
    const minutes = Math.ceil(seconds / 60);
    return { en: `${minutes} minutes`, th: `${minutes} นาที` };
  }
  return { en: `${seconds} seconds`, th: `${seconds} วินาที` };
}

const fieldNames: Record<string, Text> = {
  email: { en: 'Email', th: 'อีเมล' },
  password: { en: 'Password', th: 'รหัสผ่าน' },
  new_password: { en: 'New password', th: 'รหัสผ่านใหม่' },
  name: { en: 'Name', th: 'ชื่อ' },
  organization: { en: 'Workplace / organization', th: 'สถานที่ทำงาน / องค์กร' },
  token: { en: 'Link', th: 'ลิงก์' },
  phone: { en: 'Phone number', th: 'เบอร์โทร' },
  line_id: { en: 'LINE ID', th: 'LINE ID' },
};

/**
 * Same phone rule as the License Server (API 0.4.0): 0-9, +, -, spaces, 9–20 characters; without spaces and
 * dashes a Thai number 0 + 8–9 digits, or + and 8–15 digits not starting with 0. Returns the compact number
 * to send, or null when it is not valid. The server checks again and stores E.164.
 */
export function compactPhone(raw: string): string | null {
  const value = raw.trim();
  if (!/^[0-9+\-\s]{9,20}$/.test(value)) return null;
  const compact = value.replace(/[\s-]/g, '');
  return /^0\d{8,9}$/.test(compact) || /^\+[1-9]\d{7,14}$/.test(compact)
    ? compact
    : null;
}

/** LINE ID rule of API 0.4.0: optional @, then 1–50 of A-Z a-z 0-9 . _ - */
export const LINE_ID_RE = /^@?[A-Za-z0-9._-]{1,50}$/;

/** Where a message is shown changes the wording for link and sign-in errors. */
export type MessageContext =
  | 'register'
  | 'login'
  | 'verify'
  | 'forgot'
  | 'reset'
  | 'account'
  | 'trial'
  | 'download';

export function errorText(error: ApiError, context: MessageContext): Text {
  const wait = error.retryAfter;
  switch (error.code) {
    case 'NETWORK':
      return {
        en: 'Cannot connect. Check your internet connection and try again.',
        th: 'เชื่อมต่อไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่อีกครั้ง',
      };
    case 'NOT_DEPLOYED':
      return {
        en: 'Accounts are not open on this website yet. Please try again later.',
        th: 'ระบบบัญชียังไม่เปิดให้บริการบนเว็บไซต์นี้ โปรดลองใหม่ภายหลัง',
      };
    case 'BT-LIC-0400': {
      const field = (error.detail ?? '').split(':')[0].split('.').pop() ?? '';
      // A malformed email-link token is a bad link to the user, not a form field.
      if (field === 'token' || context === 'verify')
        return {
          en: 'This link is not valid. Please use the latest link from your email.',
          th: 'ลิงก์ไม่ถูกต้อง โปรดใช้ลิงก์ล่าสุดจากอีเมล',
        };
      const name = fieldNames[field];
      return name
        ? {
            en: `Please check the ${name.en.toLowerCase()} field.`,
            th: `กรุณาตรวจสอบช่อง${name.th}`,
          }
        : {
            en: 'Some information is missing or invalid. Please check the form.',
            th: 'ข้อมูลไม่ครบหรือไม่ถูกต้อง กรุณาตรวจสอบแบบฟอร์ม',
          };
    }
    case 'BT-LIC-0401':
      return context === 'download'
        ? {
            en: 'The download link has expired. Please select Download again.',
            th: 'ลิงก์ดาวน์โหลดหมดอายุ กรุณากดดาวน์โหลดใหม่',
          }
        : {
            en: 'This link is not valid. Please use the latest link from your email.',
            th: 'ลิงก์ไม่ถูกต้อง โปรดใช้ลิงก์ล่าสุดจากอีเมล',
          };
    case 'BT-LIC-0402':
      return context === 'reset'
        ? {
            en: 'This reset link has expired (links last 30 minutes). Please request a new one.',
            th: 'ลิงก์รีเซ็ตรหัสผ่านหมดอายุแล้ว (ใช้ได้ 30 นาที) กรุณาขอลิงก์ใหม่',
          }
        : {
            en: 'This verification link has expired (links last 24 hours). Please request a new one.',
            th: 'ลิงก์ยืนยันอีเมลหมดอายุแล้ว (ใช้ได้ 24 ชั่วโมง) กรุณาขอลิงก์ใหม่',
          };
    case 'BT-LIC-0403':
      return context === 'reset'
        ? {
            en: 'This reset link has already been used. Request a new one if you still need to change your password.',
            th: 'ลิงก์นี้ถูกใช้ไปแล้ว หากยังต้องการเปลี่ยนรหัสผ่าน กรุณาขอลิงก์ใหม่',
          }
        : {
            en: 'Your email is already verified. You can sign in.',
            th: 'ยืนยันอีเมลแล้ว เข้าสู่ระบบได้เลย',
          };
    case 'BT-LIC-1401':
      return {
        en: 'Please sign in to continue.',
        th: 'กรุณาเข้าสู่ระบบก่อนดำเนินการต่อ',
      };
    case 'BT-LIC-1402':
      return {
        en: 'Email or password is incorrect.',
        th: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
      };
    case 'BT-LIC-1403':
      return context === 'download'
        ? {
            en: 'Please verify your email before downloading.',
            th: 'กรุณายืนยันอีเมลก่อนดาวน์โหลด',
          }
        : {
            en: 'Please verify your email first. Check your inbox for the verification link.',
            th: 'กรุณายืนยันอีเมลก่อน โดยกดลิงก์ในอีเมลที่เราส่งไป',
          };
    case 'BT-LIC-1405':
      return {
        en: 'Your session could not be confirmed. Please refresh the page and try again.',
        th: 'ยืนยันเซสชันไม่ได้ กรุณารีเฟรชหน้าแล้วลองใหม่',
      };
    case 'BT-LIC-1408':
      return {
        en: 'This account is locked for a while after too many attempts. Try again in 15 minutes.',
        th: 'บัญชีถูกล็อกชั่วคราวเพราะลองหลายครั้งเกินไป ลองใหม่ใน 15 นาที',
      };
    case 'BT-LIC-4403':
      return {
        en: 'Your organization has already used its Vision Forge Lite trial.',
        th: 'องค์กรนี้ใช้สิทธิ์ทดลอง Vision Forge Lite ไปแล้ว',
      };
    case 'BT-LIC-4404':
      return {
        en: 'This version is not available for download yet.',
        th: 'ยังไม่เปิดให้ดาวน์โหลดรุ่นนี้',
      };
    case 'BT-LIC-0429': {
      const w = waitText(wait ?? 60);
      return {
        en: `Too many attempts. Please try again in ${w.en}.`,
        th: `ส่งคำขอถี่เกินไป กรุณาลองใหม่ใน ${w.th}`,
      };
    }
    case 'BT-LIC-5504': {
      const w = wait ? waitText(wait) : null;
      return {
        en: `Our email service is not working right now, so nothing was saved. Please try again ${w ? `in ${w.en}` : 'later'}.`,
        th: `ระบบส่งอีเมลขัดข้อง ยังไม่มีการบันทึกข้อมูล กรุณาลองใหม่${w ? `ใน ${w.th}` : 'ภายหลัง'}`,
      };
    }
    case 'BT-LIC-5503': {
      const w = wait ? waitText(wait) : null;
      return {
        en: `The account service is temporarily unavailable.${w ? ` Please try again in ${w.en}.` : ' Please try again shortly.'}`,
        th: `ระบบบัญชีไม่พร้อมใช้งานชั่วคราว${w ? ` กรุณาลองใหม่ใน ${w.th}` : ' กรุณาลองใหม่อีกครั้ง'}`,
      };
    }
    default:
      return {
        en: `Something went wrong (${error.code}). Please try again later.`,
        th: `เกิดข้อผิดพลาด (${error.code}) กรุณาลองใหม่ภายหลัง`,
      };
  }
}

// ------------------------------------------------------------------ page helpers

export type Tone = 'info' | 'success' | 'error';

/** Show a message in a live region. Errors use role=alert so screen readers announce them. */
export function showMessage(
  region: Element | null,
  text: Text | null,
  tone: Tone = 'info',
): void {
  if (!region) return;
  const box = region as HTMLElement;
  box.replaceChildren();
  box.hidden = !text;
  if (!text) return;
  box.dataset.tone = tone;
  box.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  box.append(el('p', text));
}

/** Errors after which the server asks the client to wait (Retry-After) before sending again. */
const WAIT_CODES = new Set(['BT-LIC-0429', 'BT-LIC-5504', 'BT-LIC-5503']);
/** Longest time a submit button stays locked; the message still shows the server's full wait. */
const MAX_HOLD_SECONDS = 3600;

/** Keep a form's submit button disabled until Retry-After has passed. */
export function holdForRetry(form: HTMLFormElement, result: unknown): void {
  const error = result as Partial<ApiError> | null | undefined;
  if (
    !error ||
    error.ok !== false ||
    !error.code ||
    !WAIT_CODES.has(error.code) ||
    !error.retryAfter
  )
    return;
  const seconds = Math.min(error.retryAfter, MAX_HOLD_SECONDS);
  const buttons = Array.from(
    form.querySelectorAll<HTMLButtonElement>('button[type=submit]'),
  );
  const until = Date.now() + seconds * 1000;
  form.dataset.waitUntil = String(until);
  buttons.forEach((b) => (b.disabled = true));
  window.setTimeout(() => {
    if (form.dataset.waitUntil !== String(until)) return;
    delete form.dataset.waitUntil;
    if (form.dataset.busy !== 'true')
      buttons.forEach((b) => (b.disabled = false));
  }, seconds * 1000);
}

/**
 * Disable a form's controls while a request runs, so it cannot be sent twice.
 * If the task returns an API error with Retry-After (429 / 5504 / 5503), the submit
 * button stays disabled until that time has passed.
 */
export async function whileBusy<T>(
  form: HTMLFormElement,
  task: () => Promise<T>,
): Promise<T> {
  const controls = Array.from(
    form.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      'button, input',
    ),
  );
  if (form.dataset.busy === 'true') return Promise.reject(new Error('busy'));
  form.dataset.busy = 'true';
  form.setAttribute('aria-busy', 'true');
  const wasDisabled = controls.map((c) => c.disabled);
  controls.forEach((c) => (c.disabled = true));
  let value: T | undefined;
  try {
    value = await task();
    return value;
  } finally {
    controls.forEach((c, i) => (c.disabled = wasDisabled[i]));
    form.dataset.busy = 'false';
    form.removeAttribute('aria-busy');
    holdForRetry(form, value);
  }
}

/** Disable one button while a request runs. */
export async function buttonBusy<T>(
  button: HTMLButtonElement,
  task: () => Promise<T>,
): Promise<T> {
  if (button.disabled) return Promise.reject(new Error('busy'));
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/** Read a one-time token from ?token= and remove it from the address bar and history at once. */
export function takeTokenFromUrl(): string | null {
  const token = new URLSearchParams(location.search).get('token');
  if (location.search) history.replaceState(null, '', location.pathname);
  return token && /^[A-Za-z0-9_-]{16,256}$/.test(token)
    ? token
    : token
      ? ''
      : null;
}

/** Only same-site paths are allowed after sign-in (no open redirect). */
export function safeNext(fallback = '/account/'): string {
  const next = new URLSearchParams(location.search).get('next') ?? '';
  return next.startsWith('/') && !next.startsWith('//') && !next.includes('\\')
    ? next
    : fallback;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(lang() === 'th' ? 'th-TH' : 'en-GB', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
