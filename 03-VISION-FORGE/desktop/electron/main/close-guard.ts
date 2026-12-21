/**
 * BUG-02 P0 (BT-04.04): the main window may not close while the renderer still holds annotation edits the
 * engine host has not confirmed. Pure state machine (no Electron import) so every close path can be unit tested.
 *
 * - Closing (window button, Alt+F4, app menu Quit, updater quit) asks the renderer first. The renderer saves,
 *   then answers `close`, or the user decides (`cancel`, or `discard` after an explicit confirmation).
 * - One question at a time: repeated close requests never open a second dialog.
 * - Never stuck open: if the renderer does not answer, or hangs while a question is open, a native dialog
 *   lets the user wait or close anyway. Nothing is ever discarded without the user choosing it.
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
    if (this.phase === 'asking') this.toIdle();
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
    this.requestId += 1;
    this.phase = 'asking';
    this.acked = false;
    this.late = null;
    if (!this.host.sendRequest(this.requestId)) {
      // Renderer gone: there is no renderer memory left to protect.
      this.phase = 'allowed';
      return true;
    }
    this.stopTimer = this.host.startTimer(() => {
      this.stopTimer = null;
      if (this.phase === 'asking' && !this.acked) void this.goNative('no_answer');
    }, this.timeoutMs);
    return false;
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
    // are refused and a renderer reset only matters in 'asking'.
    const closeAnyway = await this.host.askNative();
    if (closeAnyway) {
      this.host.log('warn', 'close_forced_without_renderer');
      this.finish();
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
