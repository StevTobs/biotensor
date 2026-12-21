import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  CloseGuard,
  askNativeClose,
  parseCloseAnswer,
  wireCloseGuard,
  type CloseGuardHost,
  type GuardedWindow,
  type NativeCloseBox,
} from '../../electron/main/close-guard';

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

describe('BUG-02 close guard: updater prepareQuit (installer only after the close is allowed)', () => {
  it('nothing can hold edits (guard not armed): allowed at once, nothing asked', async () => {
    const { guard, host } = harness();
    await expect(guard.prepareQuit()).resolves.toBe(true);
    expect(host.sendRequest).not.toHaveBeenCalled();
  });

  it('asks the renderer and resolves true on "close", without closing the window itself', async () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    const p = guard.prepareQuit();
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
    guard.answer(lastId(), 'busy');
    guard.answer(lastId(), 'close');
    await expect(p).resolves.toBe(true);
    expect(host.closeWindow).not.toHaveBeenCalled(); // the updater starts the installer, then quits
    guard.beforeQuit();
    expect(guard.requestClose()).toBe(true); // the updater's quit closes the window without asking again
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
  });

  it('cancel close: resolves false (no installer), the app stays and the next close asks again', async () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    const p = guard.prepareQuit();
    guard.answer(lastId(), 'busy');
    guard.answer(lastId(), 'cancel');
    await expect(p).resolves.toBe(false);
    expect(host.closeWindow).not.toHaveBeenCalled();
    expect(guard.requestClose()).toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
  });

  it('save failed and the user is still deciding: stays pending (no automatic installer start)', async () => {
    const { guard, lastId } = harness();
    guard.arm();
    let settled = false;
    void guard.prepareQuit().then(() => {
      settled = true;
    });
    guard.answer(lastId(), 'busy'); // the renderer shows "could not save" and waits for the user
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
  });

  it('explicit discard resolves true and is logged', async () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    const p = guard.prepareQuit();
    guard.answer(lastId(), 'discard', 2);
    await expect(p).resolves.toBe(true);
    expect(host.log).toHaveBeenCalledWith('warn', 'close_discarded_unsaved_edits', { pictures: 2 });
  });

  it('repeated update requests, or one while a close is being decided, are refused (one question only)', async () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    const first = guard.prepareQuit();
    await expect(guard.prepareQuit()).resolves.toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
    expect(guard.requestClose()).toBe(false); // the window X during the question: no second question
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
    guard.answer(lastId(), 'close');
    await expect(first).resolves.toBe(true);

    const other = harness();
    other.guard.arm();
    other.guard.requestClose(); // a window close is being decided
    await expect(other.guard.prepareQuit()).resolves.toBe(false);
  });

  it('renderer timeout: native "wait" refuses the update, "close without saving" allows it', async () => {
    const a = harness();
    a.guard.arm();
    const p = a.guard.prepareQuit();
    await a.expire();
    await a.native(false);
    await expect(p).resolves.toBe(false);

    const b = harness();
    b.guard.arm();
    const q = b.guard.prepareQuit();
    await b.expire();
    await b.native(true);
    await expect(q).resolves.toBe(true);
    expect(b.host.closeWindow).not.toHaveBeenCalled();
  });

  it('installer launch failure: abortQuit keeps the app open, and the next close asks again', async () => {
    const { guard, host, lastId } = harness();
    guard.arm();
    const p = guard.prepareQuit();
    guard.answer(lastId(), 'close');
    await p;
    guard.abortQuit();
    expect(guard.state).toBe('idle');
    expect(guard.requestClose()).toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
  });

  it('a renderer reload while the update waits refuses it (logged)', async () => {
    const { guard, host } = harness();
    guard.arm();
    const p = guard.prepareQuit();
    guard.rendererReset();
    await expect(p).resolves.toBe(false);
    expect(host.log).toHaveBeenCalledWith('warn', 'close_interrupted_renderer_reset', {
      quit: false,
      update: true,
    });
  });
});

describe('BUG-02 close guard: renderer reload while the native dialog is open (QA-02, no deadlock)', () => {
  /** Close asked, no answer in time: the native dialog is open. */
  async function nativeOpen(opts: { update?: boolean } = {}) {
    const h = harness();
    h.guard.arm();
    const update = opts.update ? h.guard.prepareQuit() : null;
    if (!opts.update) expect(h.guard.requestClose()).toBe(false);
    await h.expire();
    expect(h.host.askNative).toHaveBeenCalledTimes(1);
    return { ...h, update };
  }

  it('late "busy", then reload, then "wait": the question ends (idle, logged), never stuck in asking', async () => {
    const { guard, host, native, lastId } = await nativeOpen();
    guard.answer(lastId(), 'busy'); // the old renderer acknowledged while the native dialog was up
    guard.rendererReset();
    expect(host.log).toHaveBeenCalledWith('warn', 'close_interrupted_renderer_reset', {
      quit: false,
      update: false,
      during: 'native',
    });
    await native(false);
    expect(guard.state).toBe('idle');
    expect(host.closeWindow).not.toHaveBeenCalled();
  });

  it('after "wait" a new close can start: the reloaded renderer is asked again, with a new timeout', async () => {
    const { guard, host, native, lastId, expire } = await nativeOpen();
    const oldId = lastId();
    guard.answer(oldId, 'busy');
    guard.rendererReset();
    await native(false);
    guard.arm(); // the reloaded renderer listens again (it may hold new edits)
    expect(guard.requestClose()).toBe(false); // asked, not closed past its edits
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
    expect(lastId()).toBeGreaterThan(oldId);
    await expire(); // and if it does not answer either, the native dialog comes back (never stuck)
    expect(host.askNative).toHaveBeenCalledTimes(2);
    await native(true);
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('after "wait" with the renderer not armed yet: the next close goes through (its memory is empty)', async () => {
    const { guard, host, native, lastId } = await nativeOpen();
    guard.answer(lastId(), 'busy');
    guard.rendererReset();
    await native(false);
    expect(guard.requestClose()).toBe(true);
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
  });

  it('an answer of the renderer that is gone is ignored, also a "close" ("wait" does not close)', async () => {
    const { guard, host, native, lastId } = await nativeOpen();
    const oldId = lastId();
    guard.rendererReset();
    guard.answer(oldId, 'close');
    await native(false);
    expect(host.closeWindow).not.toHaveBeenCalled();
    expect(guard.state).toBe('idle');
  });

  it('repeated closes after the reload, while the native dialog is open: no second dialog, no second question', async () => {
    const { guard, host, native } = await nativeOpen();
    guard.rendererReset();
    guard.setResponsive(false);
    expect(guard.requestClose()).toBe(false);
    expect(guard.requestClose()).toBe(false);
    await Promise.resolve();
    expect(host.askNative).toHaveBeenCalledTimes(1);
    expect(host.sendRequest).toHaveBeenCalledTimes(1);
    await native(false);
    expect(guard.state).toBe('idle');
  });

  it('"close without saving" after the reload still closes (and continues a menu Quit)', async () => {
    const { guard, host, native } = await nativeOpen();
    guard.beforeQuit();
    guard.rendererReset();
    await native(true);
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.quitApp).toHaveBeenCalledTimes(1);
  });

  it('updater waiting: reload during the native dialog, then "wait" refuses the update (no installer); a later one asks again', async () => {
    const { guard, host, native, lastId, update } = await nativeOpen({ update: true });
    guard.answer(lastId(), 'busy');
    guard.rendererReset();
    await native(false);
    await expect(update).resolves.toBe(false);
    guard.arm();
    const again = guard.prepareQuit();
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
    guard.answer(lastId(), 'close');
    await expect(again).resolves.toBe(true);
  });

  it('a reload after "wait" was already answered does not leak into the next question', async () => {
    const { guard, host, native, lastId, expire } = await nativeOpen();
    guard.rendererReset();
    await native(false);
    guard.arm();
    guard.requestClose();
    await expire(); // second native dialog, renderer NOT reset this time
    guard.answer(lastId(), 'busy');
    guard.answer(lastId(), 'cancel');
    await native(false);
    // the late "cancel" of the live renderer is applied: idle, nothing closed
    expect(guard.state).toBe('idle');
    expect(host.log).toHaveBeenCalledWith('info', 'close_cancelled', { pictures: 0 });
    expect(host.closeWindow).not.toHaveBeenCalled();
  });
});

describe('BUG-02 close guard: late "busy" of the old renderer arriving after the reload (no deadlock)', () => {
  /** The native dialog is open because the renderer did not answer in time. */
  async function nativeOpen(opts: { update?: boolean } = {}) {
    const h = harness();
    h.guard.arm();
    const update = opts.update ? h.guard.prepareQuit() : null;
    if (!opts.update) expect(h.guard.requestClose()).toBe(false);
    await h.expire();
    expect(h.guard.state).toBe('native');
    return { ...h, update };
  }

  it('native dialog: reload, THEN the old "busy" arrives, user picks "wait": idle, and the next close asks the new renderer', async () => {
    const { guard, host, native, lastId } = await nativeOpen();
    const oldId = lastId();
    guard.rendererReset(); // 1. the renderer reloads (its memory and its save are gone)
    guard.answer(oldId, 'busy'); // 2. the old renderer's "busy" was still in the IPC queue
    expect(guard.state).toBe('native'); // nothing moves while the dialog is open
    await native(false); // 3. "wait"
    expect(guard.state).toBe('idle'); // not 'asking' with a dead "busy": that would be a deadlock
    expect(host.closeWindow).not.toHaveBeenCalled();
    // 4. a new close works: the reloaded renderer (armed again, may hold new edits) is asked, not skipped
    guard.arm();
    expect(guard.requestClose()).toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
    expect(lastId()).toBeGreaterThan(oldId);
    expect(host.closeWindow).not.toHaveBeenCalled();
    // 5. and it ends: the new renderer answers "close" after saving
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.askNative).toHaveBeenCalledTimes(1); // no second dialog on the way
  });

  it('native dialog: the old "busy" arriving even later (after "wait", during the next question) cannot hold that question open', async () => {
    const { guard, host, native, lastId, expire } = await nativeOpen();
    const oldId = lastId();
    guard.rendererReset();
    await native(false);
    guard.arm();
    expect(guard.requestClose()).toBe(false); // new question to the new renderer
    guard.answer(oldId, 'busy'); // stale: must NOT stop the new question's timeout
    expect(guard.state).toBe('asking');
    await expire(); // the new renderer does not answer: the native fallback comes back, never stuck
    expect(host.askNative).toHaveBeenCalledTimes(2);
    await native(true); // "close without saving" (explicit) closes
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('asking phase: reload, then the old "busy": ignored; the next close asks again and still has its timeout', async () => {
    const { guard, host, lastId, expire, native } = harness();
    guard.arm();
    expect(guard.requestClose()).toBe(false);
    const oldId = lastId();
    guard.rendererReset();
    expect(guard.state).toBe('idle');
    guard.answer(oldId, 'busy'); // late, from the gone renderer
    expect(guard.state).toBe('idle');
    guard.arm();
    expect(guard.requestClose()).toBe(false); // edits of the new renderer are not skipped
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
    guard.answer(oldId, 'busy'); // still stale
    await expire(); // the timeout of the new question is alive: no deadlock
    expect(host.askNative).toHaveBeenCalledTimes(1);
    await native(false); // "wait", no answer from the renderer at all: idle again, a later close asks again
    expect(guard.state).toBe('idle');
    expect(guard.requestClose()).toBe(false);
    expect(host.sendRequest).toHaveBeenCalledTimes(3);
    expect(host.closeWindow).not.toHaveBeenCalled();
  });

  it('a late "close" or "discard" of the old renderer never closes the window', async () => {
    const { guard, host, native, lastId } = await nativeOpen();
    const oldId = lastId();
    guard.rendererReset();
    guard.answer(oldId, 'discard');
    await native(false);
    guard.answer(oldId, 'close');
    expect(host.closeWindow).not.toHaveBeenCalled();
    expect(host.quitApp).not.toHaveBeenCalled();
    expect(guard.state).toBe('idle');
  });

  it('menu Quit: reload + late "busy" + "wait" cancels the quit; the next window close does not quit the app', async () => {
    const { guard, host, native, lastId } = await nativeOpen();
    guard.beforeQuit();
    const oldId = lastId();
    guard.rendererReset();
    guard.answer(oldId, 'busy');
    await native(false);
    expect(guard.state).toBe('idle');
    guard.arm();
    guard.requestClose();
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.quitApp).not.toHaveBeenCalled();
  });

  it('updater: reload + late "busy" + "wait" refuses the update (no installer); a new update request asks the new renderer', async () => {
    const { guard, host, native, lastId, update } = await nativeOpen({ update: true });
    const oldId = lastId();
    guard.rendererReset();
    guard.answer(oldId, 'busy');
    await native(false);
    await expect(update).resolves.toBe(false);
    guard.arm();
    const again = guard.prepareQuit();
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
    guard.answer(oldId, 'close'); // stale "close" cannot grant the update
    guard.answer(lastId(), 'busy'); // new renderer saving
    guard.answer(lastId(), 'close'); // saved and confirmed
    await expect(again).resolves.toBe(true);
  });
});

describe('BUG-02 close guard: Electron wiring (wireCloseGuard)', () => {
  function wired() {
    const h = harness();
    const win = Object.assign(new EventEmitter(), { webContents: new EventEmitter() });
    const app = new EventEmitter();
    const onClose = vi.fn();
    // Node's EventEmitter types its listeners with any[]; Electron's BrowserWindow / app match GuardedWindow as is.
    wireCloseGuard(h.guard, win as unknown as GuardedWindow, app as unknown as GuardedWindow, onClose);
    const close = (): { prevented: boolean } => {
      const e = { prevented: false, preventDefault: () => (e.prevented = true) };
      win.emit('close', e);
      return e;
    };
    return { ...h, win, app, onClose, close };
  }

  it("the window 'close' event is prevented while the renderer decides; a close that goes through saves state", () => {
    const { guard, close, onClose, lastId } = wired();
    guard.arm();
    expect(close().prevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    guard.answer(lastId(), 'close');
    expect(close().prevented).toBe(false); // the real close that follows
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("app 'before-quit' is wired: a menu Quit continues after the renderer allowed the close", () => {
    const { guard, host, app, close, lastId } = wired();
    guard.arm();
    app.emit('before-quit');
    close();
    guard.answer(lastId(), 'close');
    expect(host.closeWindow).toHaveBeenCalledTimes(1);
    expect(host.quitApp).toHaveBeenCalledTimes(1);
  });

  it("'unresponsive' is wired: a repeated close with a hung renderer shows the native fallback", async () => {
    const { guard, host, win, close, lastId } = wired();
    guard.arm();
    close();
    guard.answer(lastId(), 'busy');
    win.emit('unresponsive');
    close();
    await Promise.resolve();
    expect(host.askNative).toHaveBeenCalledTimes(1);
  });

  it("'responsive' is wired: once the renderer recovers, a repeated close asks nothing new", () => {
    const { guard, host, win, close, lastId } = wired();
    guard.arm();
    close();
    guard.answer(lastId(), 'busy');
    win.emit('unresponsive');
    win.emit('responsive');
    close();
    expect(host.askNative).not.toHaveBeenCalled();
  });

  it('a renderer reload during a quit cancels the quit (logged); a same-document navigation does not', () => {
    const { guard, host, win, app, close } = wired();
    guard.arm();
    app.emit('before-quit');
    close();
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true }); // hash change
    expect(guard.state).toBe('asking');
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }); // reload
    expect(guard.state).toBe('idle');
    expect(host.log).toHaveBeenCalledWith('warn', 'close_interrupted_renderer_reset', {
      quit: true,
      update: false,
    });
    expect(host.quitApp).not.toHaveBeenCalled();
  });

  it("'render-process-gone' is wired: the guard resets (nothing left to protect, not armed)", () => {
    const { guard, win, close } = wired();
    guard.arm();
    close();
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(guard.state).toBe('idle');
    expect(close().prevented).toBe(false);
  });
});

describe('BUG-02 close guard: native fallback dialog', () => {
  it('Thai: "รอ" is the default and Esc; only "ปิดโดยไม่บันทึก" closes', async () => {
    const boxes: NativeCloseBox[] = [];
    const show = (response: number) => (box: NativeCloseBox) => {
      boxes.push(box);
      return Promise.resolve({ response });
    };
    await expect(askNativeClose(show(0), false)).resolves.toBe(false);
    await expect(askNativeClose(show(1), false)).resolves.toBe(true);
    expect(boxes[0]).toMatchObject({
      type: 'warning',
      message: 'Vision Forge ไม่ตอบสนอง',
      buttons: ['รอ', 'ปิดโดยไม่บันทึก'],
      defaultId: 0,
      cancelId: 0,
    });
    expect(boxes[0]?.detail).toMatch(/ยังไม่ได้บันทึกอาจหาย/);
  });

  it('English labels', async () => {
    let seen: NativeCloseBox | undefined;
    await askNativeClose((box) => {
      seen = box;
      return Promise.resolve({ response: 0 });
    }, true);
    expect(seen?.buttons).toEqual(['Wait', 'Close without saving']);
  });
});
