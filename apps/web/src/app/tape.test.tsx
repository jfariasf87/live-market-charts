// The tape over the app in the VHS theme: its layers only in VHS and out of the way, and its
// tracking band only now and then, never while the person is moving something, never under reduced
// motion.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from './store.ts';
import { BAND_EVERY_MS, BAND_PASS_MS, BAND_STILL_MS, TrackingBand } from './tape.ts';
import { cleanup, FakeServer, FakeTimers, renderApp, settle, viewport } from './testing.tsx';

/** A band on fake time, and what it showed, pass by pass. */
function band() {
  const timers = new FakeTimers();
  const shown: boolean[] = [];
  const made = new TrackingBand({
    timer: timers.timer,
    now: () => timers.now,
    onPass: (passing) => shown.push(passing),
  });
  return { timers, shown, made };
}

describe('the tracking band', () => {
  it('runs once now and then on a still page, and crosses the screen in its time', () => {
    const { timers, shown } = band();
    timers.advance(BAND_EVERY_MS - 1);
    expect(shown).toEqual([]);
    timers.advance(1);
    expect(shown).toEqual([true]);
    timers.advance(BAND_PASS_MS - 1);
    expect(shown).toEqual([true]);
    timers.advance(1);
    expect(shown).toEqual([true, false]);
    timers.advance(BAND_EVERY_MS);
    expect(shown).toEqual([true, false, true]);
  });

  it('stops at once when the person moves something, and waits for the page to be still', () => {
    const { timers, shown, made } = band();
    timers.advance(BAND_EVERY_MS + BAND_PASS_MS / 2);
    made.touched();
    expect(shown).toEqual([true, false]);
    // The next is due a full wait later, and the page has been still since the touch.
    timers.advance(BAND_EVERY_MS);
    expect(shown).toEqual([true, false, true]);
  });

  it('never starts within a still while of a touch', () => {
    const { timers, shown, made } = band();
    timers.advance(BAND_EVERY_MS - 1_000);
    made.touched();
    timers.advance(1_000);
    expect(shown, 'due, but the page was just touched').toEqual([]);
    timers.advance(BAND_STILL_MS - 1_000 - 1);
    expect(shown).toEqual([]);
    timers.advance(1);
    expect(shown).toEqual([true]);
  });

  it('waits out what is left of the still while, however much', () => {
    const { timers, shown, made } = band();
    timers.advance(BAND_EVERY_MS - 4_000);
    made.touched();
    timers.advance(4_000);
    expect(shown, 'due, the page still for 4 s of 6').toEqual([]);
    timers.advance(BAND_STILL_MS - 4_000 - 1);
    expect(shown).toEqual([]);
    timers.advance(1);
    expect(shown).toEqual([true]);
  });

  it('keeps waiting while the person keeps working', () => {
    const { timers, shown, made } = band();
    for (let elapsed = 0; elapsed < 4 * BAND_EVERY_MS; elapsed += BAND_STILL_MS / 2) {
      made.touched();
      timers.advance(BAND_STILL_MS / 2);
    }
    expect(shown).toEqual([]);
  });

  it('stops for good, taking a pass away', () => {
    const { timers, shown, made } = band();
    timers.advance(BAND_EVERY_MS);
    made.stop();
    expect(shown).toEqual([true, false]);
    timers.advance(10 * BAND_EVERY_MS);
    expect(shown).toEqual([true, false]);
    expect(timers.waiting).toBe(0);
  });

  it('stops for good between passes without showing anything', () => {
    const { timers, shown, made } = band();
    made.stop();
    timers.advance(10 * BAND_EVERY_MS);
    expect(shown).toEqual([]);
  });
});

describe('the tape over the frame', () => {
  const signedIn = () => {
    const server = new FakeServer();
    server.password = 'a long enough passphrase';
    server.signedIn = true;
    return server;
  };
  const layers = () => [...document.querySelectorAll<HTMLElement>('.tape-layer')];

  beforeEach(() => {
    viewport(1280);
    useAppStore.getState().setTheme('dark');
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lies over the frame in VHS only, hidden from assistive technology', async () => {
    const server = signedIn();
    renderApp({ server, path: '/' });
    await settle();
    expect(layers()).toEqual([]);
    useAppStore.getState().setTheme('vhs');
    await settle();
    expect(layers().map((layer) => layer.className)).toEqual([
      'tape-layer tape-screen',
      'tape-layer tape-band',
    ]);
    expect(layers().every((layer) => layer.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  it('runs its band on the app’s timer, and stops it at a key, a drag, a press or a wheel', async () => {
    const server = signedIn();
    server.settings = { theme: 'vhs' };
    const timers = new FakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => timers.now);
    renderApp({ server, path: '/', timers });
    await settle();
    const bandLayer = () => document.querySelector<HTMLElement>('.tape-band');
    const passing = () => bandLayer()?.dataset.passing === '';
    /** Waits for the next pass: a full wait, the page still all along. */
    const nextPass = async () => {
      timers.advance(BAND_EVERY_MS);
      await settle();
    };
    const send = async (event: Event) => {
      document.body.dispatchEvent(event);
      await settle();
    };
    expect(passing()).toBe(false);
    await nextPass();
    expect(passing()).toBe(true);
    // A pointer passing over the page, no button down, is not the person moving anything.
    await send(new PointerEvent('pointermove', { bubbles: true, buttons: 0 }));
    expect(passing()).toBe(true);
    await send(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    expect(passing()).toBe(false);
    for (const event of [
      new PointerEvent('pointermove', { bubbles: true, buttons: 1 }),
      new PointerEvent('pointerdown', { bubbles: true }),
      new WheelEvent('wheel', { bubbles: true, deltaY: 40 }),
    ]) {
      await nextPass();
      expect(passing(), `before ${event.type}`).toBe(true);
      await send(event);
      expect(passing(), `after ${event.type}`).toBe(false);
    }
  });

  it('leaves the band out when the system asks for less motion', async () => {
    const server = signedIn();
    server.settings = { theme: 'vhs' };
    const real = globalThis.matchMedia;
    globalThis.matchMedia = (query: string) =>
      ({
        ...real(query),
        matches: query.includes('prefers-reduced-motion') || real(query).matches,
      }) as MediaQueryList;
    try {
      renderApp({ server, path: '/' });
      await settle();
      expect(layers().map((layer) => layer.className)).toEqual(['tape-layer tape-screen']);
    } finally {
      globalThis.matchMedia = real;
    }
  });
});
