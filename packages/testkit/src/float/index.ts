// @md/testkit/float: comparing doubles that two implementations (Rust and TypeScript, or two
// orders of the same sum) computed and that may differ in their last bits.
//
// `closeTo` is a Vitest helper that needs no import of Vitest: it throws an assertion error that
// carries `actual` and `expected`, which Vitest reports with a diff like its own matchers.

/**
 * How far apart two doubles may be. A pair is close when any one bound holds: at most `ulps`
 * representable doubles apart, or a difference within `rel` of the larger magnitude, or within
 * `abs`. An absent bound allows nothing.
 */
export interface Tolerance {
  readonly ulps?: number;
  readonly rel?: number;
  readonly abs?: number;
}

/** What `isClose` and `closeTo` allow when no tolerance is given. */
export const DEFAULT_TOLERANCE = { ulps: 4, rel: 1e-12 } as const satisfies Tolerance;

const scratch = new DataView(new ArrayBuffer(8));

/** `value`'s place in the order of all doubles: adjacent doubles differ by one, and ±0 share 0. */
function ordinal(value: number): bigint {
  scratch.setFloat64(0, value);
  const bits = scratch.getBigInt64(0);
  return bits < 0n ? -(bits & 0x7fff_ffff_ffff_ffffn) : bits;
}

/**
 * How many representable doubles lie between `a` and `b`: 0 for the same value (`0` and `-0`
 * included), 1 for neighbours. Two NaNs are 0 apart (both are Pine's `na`); a NaN and a number are
 * `Infinity` apart. Above 2^53 the count is approximate.
 */
export function ulpDistance(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) {
    return Number.isNaN(a) && Number.isNaN(b) ? 0 : Number.POSITIVE_INFINITY;
  }
  const distance = ordinal(a) - ordinal(b);
  return Number(distance < 0n ? -distance : distance);
}

/**
 * Whether `a` and `b` are within `tolerance`. Infinities equal only themselves and two NaNs are
 * equal (Pine's `na` is `na`).
 */
export function isClose(a: number, b: number, tolerance: Tolerance = DEFAULT_TOLERANCE): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return a === b || (Number.isNaN(a) && Number.isNaN(b));
  }
  const difference = Math.abs(a - b);
  return (
    ulpDistance(a, b) <= (tolerance.ulps ?? 0) ||
    difference <= (tolerance.rel ?? 0) * Math.max(Math.abs(a), Math.abs(b)) ||
    difference <= (tolerance.abs ?? 0)
  );
}

/** A failed `closeTo`, shaped as Vitest's assertion errors are so the report shows a diff. */
export class CloseToError extends Error {
  readonly actual: string;
  readonly expected: string;
  readonly showDiff = true;

  constructor(message: string, actual: string, expected: string) {
    super(message);
    this.name = 'AssertionError';
    this.actual = actual;
    this.expected = expected;
  }
}

type Values = number | ArrayLike<number>;

function listOf(values: Values): readonly number[] {
  return typeof values === 'number' ? [values] : Array.from(values);
}

/** How far apart two values are, in the tolerance's terms. */
function gap(value: number, other: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(other)) return 'not the same value';
  const difference = Math.abs(value - other);
  const rel = difference / Math.max(Math.abs(value), Math.abs(other));
  return `${ulpDistance(value, other)} ulps, ${difference} (rel ${rel.toExponential(2)}) apart`;
}

/**
 * Asserts that `actual` is within `tolerance` of `expected`: two numbers, or two lists of numbers
 * (arrays, typed arrays) of the same length compared index by index. Throws a `CloseToError`
 * naming the first index that is not.
 */
export function closeTo(
  actual: Values,
  expected: Values,
  tolerance: Tolerance = DEFAULT_TOLERANCE,
): void {
  const got = listOf(actual);
  const want = listOf(expected);
  const shown = (list: readonly number[]): string =>
    typeof actual === 'number' ? String(list[0]) : `[${list.join(', ')}]`;
  if (got.length !== want.length) {
    throw new CloseToError(
      `expected ${want.length} values, got ${got.length}`,
      shown(got),
      shown(want),
    );
  }
  const index = got.findIndex((value, at) => !isClose(value, want[at] ?? Number.NaN, tolerance));
  if (index === -1) return;
  const value = got[index] ?? Number.NaN;
  const wanted = want[index] ?? Number.NaN;
  const where = typeof actual === 'number' ? '' : ` at index ${index}`;
  throw new CloseToError(
    `expected ${value} to be close to ${wanted}${where}: ${gap(value, wanted)}, ` +
      `beyond ${JSON.stringify(tolerance)}`,
    shown(got),
    shown(want),
  );
}
