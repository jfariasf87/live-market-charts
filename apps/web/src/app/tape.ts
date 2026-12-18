// The tape's tracking band over the app in the VHS theme: now and then, once the page has been
// still a while, one pass down the screen, as a worn tape's tracking drifts. A press, a drag, a
// wheel or a key ends a pass at once and puts the next one off until the page is still again, so
// it never runs while a chart is being moved or zoomed. Framework-free over a timer and a clock.
import type { Timer } from '../ws/socket.ts';

/** The least time between two passes. */
export const BAND_EVERY_MS = 45_000;
/** How long the page must have been still before a pass. */
export const BAND_STILL_MS = 6_000;
/** How long a pass takes to cross the screen: the `tape-band` animation's length. */
export const BAND_PASS_MS = 2_400;

export interface TrackingBandOptions {
  readonly timer: Timer;
  /** A clock in milliseconds. */
  readonly now: () => number;
  /** Shows a pass, or takes it away. */
  readonly onPass: (passing: boolean) => void;
}

/** When the band runs. */
export class TrackingBand {
  readonly #options: TrackingBandOptions;
  #touched: number;
  #passing = false;
  #cancel: () => void = () => {};

  constructor(options: TrackingBandOptions) {
    this.#options = options;
    this.#touched = options.now();
    this.#wait(BAND_EVERY_MS);
  }

  /** The person pressed, dragged, scrolled or typed: a pass stops, and the next waits. */
  touched(): void {
    this.#touched = this.#options.now();
    if (this.#passing) this.#end();
  }

  /** No more passes: the theme changed, or the frame went away. */
  stop(): void {
    this.#cancel();
    if (this.#passing) {
      this.#passing = false;
      this.#options.onPass(false);
    }
  }

  #wait(ms: number): void {
    this.#cancel = this.#options.timer(ms, () => this.#due());
  }

  #due(): void {
    const still = this.#options.now() - this.#touched;
    if (still < BAND_STILL_MS) {
      this.#wait(BAND_STILL_MS - still);
      return;
    }
    this.#passing = true;
    this.#options.onPass(true);
    this.#cancel = this.#options.timer(BAND_PASS_MS, () => this.#end());
  }

  #end(): void {
    this.#cancel();
    this.#passing = false;
    this.#options.onPass(false);
    this.#wait(BAND_EVERY_MS);
  }
}
