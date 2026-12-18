// Test support for the Pine painters: outputs written as DegenView's tests write them, with the
// per-bar channels decoded as the bridge's output store holds them. Only tests import this file;
// a host decodes with `@md/pine-bridge/decode` and wraps its store with `createPineStoreView`.
import type { DecodedPineOutput, PineOutputView } from '../../api/index.ts';
import { EMPTY_PINE_OUTPUT } from './index.ts';

/** A wire `(number | null)[]` channel as a `Float64Array`, `null` read as NaN. */
export function decodeNumberChannel(values: readonly (number | null)[]): Float64Array {
  return Float64Array.from(values, (value) => value ?? Number.NaN);
}

/** A wire `boolean[]` channel as a `Uint8Array` of 0 and 1. */
export function decodeBoolChannel(values: readonly boolean[]): Uint8Array {
  return Uint8Array.from(values, (value) => (value ? 1 : 0));
}

/** An output with every field `overrides` leaves out at `EMPTY_PINE_OUTPUT`'s. */
export function emptyPineOutput(overrides: Partial<DecodedPineOutput> = {}): DecodedPineOutput {
  return { ...EMPTY_PINE_OUTPUT, ...overrides };
}

/** `output` as a view at `revision`, as `ChartEngine.setPine` takes it. */
export function toPineOutputView(output: Partial<DecodedPineOutput>, revision = 1): PineOutputView {
  return { ...emptyPineOutput(output), revision };
}
