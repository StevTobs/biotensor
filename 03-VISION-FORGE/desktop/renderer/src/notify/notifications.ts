/**
 * BT-04.01.14 Notification Center: one in-memory list for this session. Sources call notify(); the status bar
 * shows the unread count, a short toast and the full list. Nothing is stored on disk or sent anywhere.
 */
import { useSyncExternalStore } from 'react';

export type NoticeLevel = 'success' | 'info' | 'warning' | 'danger';

export interface Notice {
  id: number;
  level: NoticeLevel;
  title: string;
  body: string;
  at: Date;
  read: boolean;
  /** Same key is never added twice (e.g. one notice per licence state). */
  key?: string | undefined;
}

export const MAX_NOTICES = 100;

let items: Notice[] = [];
let nextId = 1;
const listeners = new Set<(list: Notice[]) => void>();
const emit = (): void => {
  for (const l of listeners) l(items);
};

export function notify(n: {
  level: NoticeLevel;
  title: string;
  body?: string | undefined;
  key?: string | undefined;
}): Notice | null {
  if (n.key && items.some((i) => i.key === n.key)) return null;
  const notice: Notice = {
    id: nextId++,
    level: n.level,
    title: n.title,
    body: n.body ?? '',
    at: new Date(),
    read: false,
    key: n.key,
  };
  items = [notice, ...items].slice(0, MAX_NOTICES);
  emit();
  desktopNotice(notice);
  return notice;
}

export function markAllRead(): void {
  if (!items.some((i) => !i.read)) return;
  items = items.map((i) => (i.read ? i : { ...i, read: true }));
  emit();
}

export function dismiss(id: number): void {
  items = items.filter((i) => i.id !== id);
  emit();
}

export function clearNotices(): void {
  items = [];
  emit();
}

/** Lets a source forget a key so the same notice can appear again later (e.g. licence back to normal). */
export function forgetKey(prefix: string): void {
  const before = items.length;
  items = items.map((i) => (i.key?.startsWith(prefix) ? { ...i, key: undefined } : i));
  if (before) emit();
}

const subscribe = (cb: () => void): (() => void) => {
  const l = (): void => {
    cb();
  };
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useNotices(): Notice[] {
  return useSyncExternalStore(subscribe, () => items);
}

/** For tests. */
export function resetNotices(): void {
  items = [];
  nextId = 1;
  emit();
}

let desktopEnabled = true;
/** BT-04.01.15: the user can turn system notifications off in Settings. */
export function setDesktopNotices(enabled: boolean): void {
  desktopEnabled = enabled;
}

/** When the window is in the background, a finished job also shows a system notification (text only). */
function desktopNotice(n: Notice): void {
  if (!desktopEnabled || typeof document === 'undefined' || document.hasFocus()) return;
  if (typeof Notification === 'undefined' || Notification.permission === 'denied') return;
  try {
    new Notification(n.title, { body: n.body, silent: n.level !== 'danger' });
  } catch {
    // System notifications are optional; the in-app list still has it.
  }
}
