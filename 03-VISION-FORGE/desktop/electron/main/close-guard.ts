/**
 * BUG-02 P0 (BT-04.04): the main window may not close while the renderer still holds annotation edits the
 * engine host has not confirmed. Pure state machine (no Electron import) so every close path can be unit tested.
 *
 * - Closing (window button, Alt+F4, app menu Quit) asks the renderer first. The renderer saves, then answers
 *   `close`, or the user decides (`cancel`, or `discard` after an explicit confirmation).
 * - The updater asks first with `prepareQuit()` and starts its installer only when that resolves true; nothing
 *   closes until it then quits, and `abortQuit()` keeps the app open when the installer could not start.
 * - One question at a time: repeated close requests never open a second dialog.
 * - Never stuck open: if the renderer does not answer, or hangs while a question is open, a native dialog
 *   lets the user wait or close anyway. Nothing is ever discarded without the user choosing it.
 * - A renderer reload / crash while a question is open cancels that close, quit or update (logged): the user
 *   asks again. Nothing is closed or installed on an unexpected event. If it happens while the native dialog
 *   is open, "wait" ends that question too (never waits on a renderer that is gone); "close" still closes.
 */

import type { CloseAnswer } from '../../shared/ipc';

export type { CloseAnswer };

export interface CloseGuardHost {
  /** Asks the renderer (request id). False when the renderer cannot be reached (gone or crashed). */
  sendRequest(id: number): boolean;
  /** Closes the window for real (the guard lets the next 'close' through). */
  closeWindow(): void;
  /** Continues an app quit that the close interrupted. */
  quitApp(): void;
  /** Native fallback dialog when the renderer does not answer; resolves true for "close without saving". */
  askNative(): Promise<boolean>;
  startTimer(fn: () => void, ms: number): () => void;
  log(level: 'info' | 'warn', event: string, extra?: Record<string, unknown>): void;
}

/** How long the renderer has to acknowledge a close request before the native fallback shows. */
export const CLOSE_ANSWER_TIMEOUT_MS = 5_000;

type Phase = 'idle' | 'asking' | 'native' | 'allowed';

export class CloseGuard {
  private phase: Phase = 'idle';
  /** The renderer's close guard is listening; before that it cannot hold edits worth asking about. */
  private armed = false;
  private responsive = true;
  private acked = false;
  private quitRequested = false;
  private requestId = 0;
  private stopTimer: (() => void) | null = null;
  /** An answer that came while the native dialog was open; applied when the user picks "wait". */
  private late: { answer: CloseAnswer; pictures: number } | null = null;
  /** The updater's prepareQuit() waiting for the answer: true = may close (installer may start). */
  private hold: ((allowed: boolean) => void) | null = null;
  /** prepareQuit() was granted and the updater has not quit or aborted yet. */
  private granted = false;
  /** The renderer reloaded or crashed while the native dialog was open: "wait" must not resume that question. */
  private resetWhileNative = false;

  constructor(
    private readonly host: CloseGuardHost,
    private readonly timeoutMs = CLOSE_ANSWER_TIMEOUT_MS,
  ) {}

  get state(): Phase {
    return this.phase;
  }

  /** The renderer subscribed to close requests. */
  arm(): void {
    this.armed = true;
  }

  /** The renderer reloaded or crashed: its memory (and any question it was answering) is gone. */
  rendererReset(): void {
    this.armed = false;
    this.responsive = true;
    if (this.phase === 'asking') {
      this.host.log('warn', 'close_interrupted_renderer_reset', {
        quit: this.quitRequested,
        update: this.hold !== null,
      });
      this.toIdle();
    } else if (this.phase === 'native') {
      // The native dialog cannot be taken back; the user's choice decides. Whatever the old renderer said
      // is gone with it, so "wait" ends this question (see goNative) instead of waiting for a renderer
      // that no longer exists.
      this.host.log('warn', 'close_interrupted_renderer_reset', {
        quit: this.quitRequested,
        update: this.hold !== null,
        during: 'native',
      });
      this.resetWhileNative = true;
      this.late = null;
      this.acked = false;
    }
  }

  setResponsive(responsive: boolean): void {
    this.responsive = responsive;
  }

  /** app 'before-quit': once the window is allowed to close, the quit goes on. */
  beforeQuit(): void {
    this.quitRequested = true;
  }

  /** From the window 'close' event. True lets the window close now; false means the event must be prevented. */
  requestClose(): boolean {
    switch (this.phase) {
      case 'allowed':
        return true;
      case 'native':
        return false;
      case 'asking':
        // No second dialog. Only if the renderer hangs with the question open does the native fallback show.
        if (!this.responsive) void this.goNative('unresponsive');
        return false;
      case 'idle':
        break;
    }
    if (!this.armed) {
      this.phase = 'allowed';
      return true;
    }
    if (this.ask()) return false;
    // Renderer gone: there is no renderer memory left to protect.
    this.phase = 'allowed';
    return true;
  }

  /**
   * The updater, before it starts the installer: asks like a close, but closes nothing. Resolves true when the
   * app may close (nothing unsaved, saved and confirmed, or the user chose to exit without saving), false when
   * the user cancelled or another close is already being decided. Then the updater quits (or calls abortQuit).
   */
  prepareQuit(): Promise<boolean> {
    if (this.phase !== 'idle' || this.hold) return Promise.resolve(false);
    if (!this.armed) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      this.hold = resolve;
      if (!this.ask()) {
        // Renderer gone: there is no renderer memory left to protect.
        this.hold = null;
        this.phase = 'idle';
        resolve(true);
      }
    });
  }

  /** The updater could not start its installer after prepareQuit() was granted: the app stays open. */
  abortQuit(): void {
    if (this.granted && this.phase === 'allowed') {
      this.granted = false;
      this.phase = 'idle';
      this.quitRequested = false;
      this.host.log('info', 'close_quit_aborted');
    }
  }

  /** The renderer's answer to request `id`. Answers to an older or unknown request are ignored. */
  answer(id: number, answer: CloseAnswer, pictures = 0): void {
    if (id !== this.requestId) return;
    if (this.phase === 'native') {
      this.late = { answer, pictures };
      if (answer === 'busy') this.acked = true;
      return;
    }
    if (this.phase !== 'asking') return;
    this.apply(answer, pictures);
  }

  /** Sends a new question; false when the renderer cannot be reached. */
  private ask(): boolean {
    this.requestId += 1;
    this.phase = 'asking';
    this.acked = false;
    this.late = null;
    if (!this.host.sendRequest(this.requestId)) return false;
    this.stopTimer = this.host.startTimer(() => {
      this.stopTimer = null;
      if (this.phase === 'asking' && !this.acked) void this.goNative('no_answer');
    }, this.timeoutMs);
    return true;
  }

  private apply(answer: CloseAnswer, pictures: number): void {
    switch (answer) {
      case 'busy':
        this.acked = true;
        this.clearTimer();
        return;
      case 'cancel':
        this.host.log('info', 'close_cancelled', { pictures });
        this.toIdle();
        return;
      case 'discard':
        this.host.log('warn', 'close_discarded_unsaved_edits', { pictures });
        this.finish();
        return;
      case 'close':
        this.finish();
        return;
    }
  }

  private async goNative(reason: 'no_answer' | 'unresponsive'): Promise<void> {
    if (this.phase !== 'asking') return;
    this.clearTimer();
    this.phase = 'native';
    this.host.log('warn', 'close_renderer_not_answering', { reason });
    // While the native dialog is open nothing else moves the phase: answers wait in `late`, close requests
    // are refused, and a renderer reset only marks the question as dead (resetWhileNative).
    const closeAnyway = await this.host.askNative();
    const reset = this.resetWhileNative;
    this.resetWhileNative = false;
    if (closeAnyway) {
      this.host.log('warn', 'close_forced_without_renderer');
      this.finish();
      return;
    }
    if (reset) {
      // The renderer that was asked is gone: cancel this close / quit / update; the next close asks the new
      // renderer (or closes at once if it holds nothing yet).
      this.toIdle();
      return;
    }
    const late = this.late;
    this.late = null;
    this.phase = 'asking';
    if (late) this.apply(late.answer, late.pictures);
    // still nothing from the renderer: back to idle, so the next close asks again
    else if (!this.acked) this.toIdle();
  }

  private finish(): void {
    this.clearTimer();
    this.phase = 'allowed';
    const hold = this.hold;
    if (hold) {
      // The updater starts its installer now and quits after; the window closes on that quit.
      this.hold = null;
      this.granted = true;
      hold(true);
      return;
    }
    const quit = this.quitRequested;
    this.host.closeWindow();
    if (quit) this.host.quitApp();
  }

  private toIdle(): void {
    this.clearTimer();
    this.phase = 'idle';
    this.acked = false;
    this.quitRequested = false;
    this.late = null;
    const hold = this.hold;
    this.hold = null;
    hold?.(false);
  }

  private clearTimer(): void {
    this.stopTimer?.();
    this.stopTimer = null;
  }
}

/** Checks an answer sent by the renderer; null when malformed. */
export function parseCloseAnswer(raw: unknown): { id: number; answer: CloseAnswer; pictures: number } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const { id, answer, pictures } = r;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null;
  if (answer !== 'busy' && answer !== 'close' && answer !== 'discard' && answer !== 'cancel') return null;
  const n = typeof pictures === 'number' && Number.isSafeInteger(pictures) && pictures >= 0 ? pictures : 0;
  return { id, answer, pictures: Math.min(n, 1_000_000) };
}

// ---------------------------------------------------------------- Electron wiring (structural types, testable)

type Listener = (...args: never[]) => void;
interface Emitter {
  on(event: string, listener: Listener): unknown;
}
/** The parts of a BrowserWindow the guard listens to. */
export interface GuardedWindow extends Emitter {
  readonly webContents: Emitter;
}

/**
 * Connects the guard to the main window and the app: every 'close' goes through requestClose() (prevented
 * when it says no; `onClose` runs only for a close that goes through), app 'before-quit' marks a quit,
 * unresponsive / responsive feed the native fallback, and a reload or crash of the renderer resets it.
 */
export function wireCloseGuard(
  guard: CloseGuard,
  win: GuardedWindow,
  app: Emitter,
  onClose: () => void,
): void {
  win.on('close', (event: { preventDefault(): void }) => {
    if (!guard.requestClose()) {
      event.preventDefault();
      return;
    }
    onClose();
  });
  win.on('unresponsive', () => {
    guard.setResponsive(false);
  });
  win.on('responsive', () => {
    guard.setResponsive(true);
  });
  win.webContents.on('did-start-navigation', (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    // a reload or a new page: the old renderer memory and its close guard are gone
    if (details.isMainFrame && !details.isSameDocument) guard.rendererReset();
  });
  win.webContents.on('render-process-gone', () => {
    guard.rendererReset();
  });
  app.on('before-quit', () => {
    guard.beforeQuit();
  });
}

/** Options of the native fallback dialog (a subset of Electron's MessageBoxOptions). */
export interface NativeCloseBox {
  type: 'warning';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  noLink: boolean;
}

/**
 * The native fallback when the renderer does not answer: "Wait" (default, also Esc) or "Close without saving".
 * Resolves true only for the explicit "Close without saving".
 */
export async function askNativeClose(
  show: (box: NativeCloseBox) => Promise<{ response: number }>,
  en: boolean,
): Promise<boolean> {
  const { response } = await show({
    type: 'warning',
    title: 'BIOTENSOR Vision Forge',
    message: en ? 'Vision Forge is not responding' : 'Vision Forge ไม่ตอบสนอง',
    detail: en
      ? 'Annotation edits that are not saved yet may be lost if you close now.'
      : 'การแก้ไข Annotation ที่ยังไม่ได้บันทึกอาจหายถ้าปิดตอนนี้',
    buttons: en ? ['Wait', 'Close without saving'] : ['รอ', 'ปิดโดยไม่บันทึก'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}
