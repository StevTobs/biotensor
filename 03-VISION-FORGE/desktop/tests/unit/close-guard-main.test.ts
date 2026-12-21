import { describe, expect, it, vi } from 'vitest';
import { CloseGuard, parseCloseAnswer, type CloseGuardHost } from '../../electron/main/close-guard';

/**
 * BUG-02 P0 (BT-04.04): the main process may close the window only after the renderer answered (saved, or the
 * user chose), never opens a second question, and never stays stuck open when the renderer does not answer.
 */
function harness(opts: { reachable?: boolean } = {}) {
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let nativeAnswer: (closeAnyway: boolean) => void = () => undefined;
  const host = {
    sendRequest: vi.fn<(id: number) => boolean>(() => opts.reachable ?? true),
    closeWindow: vi.fn(),
    quitApp: vi.fn(),
    askNative: vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          nativeAnswer = resolve;
        }),
    ),
    startTimer: vi.fn((fn: () => void, ms: number) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    }),
    log: vi.fn(),
  } satisfies CloseGuardHost;
  const guard = new CloseGuard(host, 5000);
  /** Runs the newest live timer (the renderer did not answer in time). */
  const expire = async (): Promise<void> => {
    const t = timers.filter((x) => x.live).at(-1);
    if (!t) throw new Error('no live timer');
    t.live = false;
    t.fn();
    await Promise.resolve();
  };
  const native = async (closeAnyway: boolean): Promise<void> => {
    nativeAnswer(closeAnyway);
    await new Promise((r) => setTimeout(r, 0));
  };
  const lastId = (): number => host.sendRequest.mock.calls.at(-1)?.[0] ?? 0;
  return { guard, host, timers, expire, native, lastId };
}

describe('BUG-02 close guard (main process)', () => {
  it('closes at once when the renderer never armed the guard (nothing could hold edits)', () => {
    const { guard, host } = harness();
    expect(guard.requestClose()).toBe(true);
    expect(host.sendRequest).not.toHaveBeenCalled();
  });

  it('no pending edits: holds the close, asks once, then closes when the renderer answers "close"', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    expect(guard.requestClose()).toBe(false); // the 'close' event is prevented
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    // the real close that follows goes through
    expect(guard.requestClose()).toBe(true);
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
  });

  it('repeated close requests while a question is open never ask again (one dialog only)', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    guard.requestClose();
    guard.answer(lastId(), 'busy');
    for (let i = 0; i < 5; i += 1) expect(guard.requestClose()).toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
    expect(host.askNative).not.toHaveBeenCalled();
    expect(host.closeWindow).not.toHaveBeenCalled();
  });

  it('"busy" (saving) keeps the window open past the answer timeout; the save may take long', async () => {
    const { guard, host, timers, lastId } = harness();
    guard.arm();
    guard.requestClose();
    guard.answer(lastId(), 'busy');
    expect(timers.every((t) => !t.live)).toBe(true); // timer stopped by the acknowledgement
    expect(host.askNative).not.toHaveBeenCalled();
    guard.answer(lastId(), 'close');
    await Promise.resolve();
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('cancel keeps the window open, and the next close asks again', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    guard.requestClose();
    guard.answer(lastId(), 'busy');
    guard.answer(lastId(), 'cancel');
    expect(host.closeWindow).not.toHaveBeenCalled();
    expect(guard.state).toBe('idle');
    expect(guard.requestClose()).toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
  });

  it('discard closes only on the explicit answer, and is logged with the number of pictures', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    guard.requestClose();
    guard.answer(lastId(), 'busy');
    expect(host.closeWindow).not.toHaveBeenCalled();
    guard.answer(lastId(), 'discard', 3);
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.log).toHaveBeenCalledWith('warn', 'close_discarded_unsaved_edits', { pictures: 3 });
  });

  it('answers to an older request are ignored (a stale "close" never closes the window)', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    guard.requestClose();
    const first = lastId();
    guard.answer(first, 'cancel');
    guard.requestClose();
    guard.answer(first, 'close'); // stale
    expect(host.closeWindow).not.toHaveBeenCalled();
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('quit from the menu / updater: the quit goes on after the renderer allowed the close', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    guard.beforeQuit();
    guard.requestClose();
    expect(host.quitApp).not.toHaveBeenCalled();
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.quitApp).toHaveBeenCalledTimes(1);
  });

  it('a cancelled quit is forgotten: a later window close does not quit the app', () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    guard.beforeQuit();
    guard.requestClose();
    guard.answer(lastId(), 'cancel');
    guard.requestClose();
    guard.answer(lastId(), 'close');
    expect(host.quitApp).not.toHaveBeenCalled();
  });

  it('no answer in time: the native dialog appears; "wait" keeps the window and the next close asks again', async () => {
    const { guard, host, expire, native } = harness();
    guard.arm();
    guard.requestClose();
    await expire();
    expect(host.askNative).toHaveBeenCalledTimes(1);
    expect(guard.requestClose()).toBe(false); // no second dialog while the native one is open
    expect(host.askNative).toHaveBeenCalledTimes(1);
    await native(false);
    expect(host.closeWindow).not.toHaveBeenCalled();
    expect(guard.state).toBe('idle');
    guard.requestClose();
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
  });

  it('no answer in time: "close without saving" in the native dialog closes the app (never stuck open)', async () => {
    const { guard, host, expire, native } = harness();
    guard.arm();
    guard.beforeQuit();
    guard.requestClose();
    await expire();
    await native(true);
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.quitApp).toHaveBeenCalledTimes(1);
    expect(host.log).toHaveBeenCalledWith('warn', 'close_forced_without_renderer');
  });

  it('an answer that arrives while the native dialog is open is applied when the user chooses "wait"', async () => {
    const { guard, host, expire, native, lastId } = harness();
    guard.arm();
    guard.requestClose();
    await expire();
    guard.answer(lastId(), 'busy');
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).not.toHaveBeenCalled(); // not while the native dialog is up
    await native(false);
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('renderer hangs after acknowledging: a repeated close shows the native fallback', async () => {
    const { guard, host, lastId, native } = harness();
    guard.arm();
    guard.requestClose();
    guard.answer(lastId(), 'busy');
    guard.setResponsive(false);
    guard.requestClose();
    await Promise.resolve();
    expect(host.askNative).toHaveBeenCalledTimes(1);
    await native(false);
    // the renderer had acknowledged: still waiting for its answer, not reset
    expect(guard.state).toBe('asking');
  });

  it('renderer unreachable or reset: nothing left in its memory, so the window closes', () => {
    const gone = harness({ reachable: false });
    gone.guard.arm();
    expect(gone.guard.requestClose()).toBe(true);

    const reset = harness();
    reset.guard.arm();
    reset.guard.requestClose();
    reset.guard.rendererReset(); // reloaded / crashed while asking
    expect(reset.guard.state).toBe('idle');
    expect(reset.guard.requestClose()).toBe(true); // not armed again yet
  });

  it('parseCloseAnswer accepts only well-formed answers', () => {
    expect(parseCloseAnswer({ id: 2, answer: 'close', pictures: 0 })).toEqual({
      id: 2,
      answer: 'close',
      pictures: 0,
    });
    expect(parseCloseAnswer({ id: 2, answer: 'discard' })).toEqual({ id: 2, answer: 'discard', pictures: 0 });
    expect(parseCloseAnswer({ id: 2, answer: 'quit' })).toBeNull();
    expect(parseCloseAnswer({ id: 0, answer: 'close' })).toBeNull();
    expect(parseCloseAnswer({ id: 1.5, answer: 'close' })).toBeNull();
    expect(parseCloseAnswer('close')).toBeNull();
    expect(parseCloseAnswer(null)).toBeNull();
    expect(parseCloseAnswer({ id: 1, answer: 'busy', pictures: -4 })?.pictures).toBe(0);
  });
});
