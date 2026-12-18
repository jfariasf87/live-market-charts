// The tape over the app while the VHS theme shows: its scanlines and grain, still, in one fixed
// layer over the pages and under every menu and dialog, never in the way of a tap; and its tracking
// band now and then, while nothing moves and the system does not ask for less motion. Decoration:
// assistive technology skips it.
import { useEffect, useState } from 'react';
import type { Timer } from '../ws/socket.ts';
import { useMediaQuery, useResolvedTheme } from './media.ts';
import { useServices } from './services.tsx';
import { TrackingBand } from './tape.ts';

const browserTimer: Timer = (ms, callback) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

/** What the person does that stops the band: a press, a drag, a wheel, a key. */
const TOUCHES = ['pointerdown', 'wheel', 'keydown'] as const;

/** The tracking band, on the app's timer (a test's, or the browser's). */
function Band() {
  const timer = useServices().socket?.timer ?? browserTimer;
  const [passing, setPassing] = useState(false);
  useEffect(() => {
    const band = new TrackingBand({ timer, now: () => performance.now(), onPass: setPassing });
    const touched = () => band.touched();
    const moved = (event: PointerEvent) => {
      if (event.buttons !== 0) band.touched();
    };
    const listening = { capture: true, passive: true } as const;
    for (const touch of TOUCHES) globalThis.addEventListener(touch, touched, listening);
    globalThis.addEventListener('pointermove', moved, listening);
    return () => {
      for (const touch of TOUCHES) globalThis.removeEventListener(touch, touched, listening);
      globalThis.removeEventListener('pointermove', moved, listening);
      band.stop();
    };
  }, [timer]);
  return (
    <div
      className="tape-layer tape-band"
      data-passing={passing ? '' : undefined}
      aria-hidden="true"
    />
  );
}

/** The tape's layers, in the VHS theme only. */
export function TapeLayers() {
  const theme = useResolvedTheme();
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  if (theme !== 'vhs') return null;
  return (
    <>
      <div className="tape-layer tape-screen" aria-hidden="true" />
      {still ? null : <Band />}
    </>
  );
}
