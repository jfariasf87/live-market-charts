import { describe, expect, it } from 'vitest';
import { toBarBlock } from './block.ts';
import { fnv1a64, Lcg, utf8Bytes } from './lcg.ts';
import {
  CORPUS_SPACING_MS,
  CORPUS_START_MS,
  SECURITY_HISTORY_BARS,
  SyntheticSecurityData,
  syntheticBars,
} from './synthetic.ts';

/** A bar block's bytes, little-endian as the Rust engine's `bars::encode` wrote them. */
function littleEndian(block: Float64Array): Uint8Array {
  const bytes = new Uint8Array(block.length * 8);
  const view = new DataView(bytes.buffer);
  block.forEach((value, at) => {
    view.setFloat64(at * 8, value, true);
  });
  return bytes;
}

/** A double's bits, as the golden values below are written. */
function bits(value: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return `0x${view.getBigUint64(0).toString(16).padStart(16, '0')}`;
}

// The golden values came from the Rust engine this repository had until F-01: its `smoke` example
// wrote `bars.f64`, 5,000 bars of `corpus.rs`'s walk at an hour's spacing (`synthetic_bars`). The digest is FNV-1a 64 over the first
// 1,000 bars' 56,000 bytes of that file; the rows are the bits of bars 0 to 4 and 999 in
// `[openTime, closeTime, open, high, low, close, volume]` order. All 5,000 bars matched when the
// digest was taken.
const SMOKE_SPACING_MS = 3_600_000;
const SMOKE_DIGEST_1000 = 0xaa20_6a01_705d_9a13n;
const SMOKE_ROWS: Readonly<Record<number, readonly string[]>> = {
  0: [
    '0x4278bcfe56800000',
    '0x4278bd01c5680000',
    '0x4059000000000000',
    '0x40590dd96a01801c',
    '0x4058c08a9af716fe',
    '0x4058f8dc9d8b3d1d',
    '0x408449e73fb1d4e2',
  ],
  1: [
    '0x4278bd01c5680000',
    '0x4278bd0534500000',
    '0x4058f8dc9d8b3d1d',
    '0x405970872b45219c',
    '0x4058e293e46ae8cd',
    '0x405959ba6591bd31',
    '0x405926193565aef2',
  ],
  2: [
    '0x4278bd0534500000',
    '0x4278bd08a3380000',
    '0x405959ba6591bd31',
    '0x4059c25233a3de65',
    '0x4059448715837953',
    '0x4059bef62dfcdf05',
    '0x407aec285da5a56d',
  ],
  3: [
    '0x4278bd08a3380000',
    '0x4278bd0c12200000',
    '0x4059bef62dfcdf05',
    '0x4059d1267c16f3ba',
    '0x405979d1ab46caf4',
    '0x405997b2cfb57d56',
    '0x408be79bef0a1ca2',
  ],
  4: [
    '0x4278bd0c12200000',
    '0x4278bd0f81080000',
    '0x405997b2cfb57d56',
    '0x405a07737d534209',
    '0x4059621c22d120a3',
    '0x4059dc945d08acdf',
    '0x4084b50f10cd1c7d',
  ],
  999: [
    '0x4278ca6421d80000',
    '0x4278ca6790c00000',
    '0x404c1f5bf30733d0',
    '0x404c6c691c875683',
    '0x404bf10dbbd01622',
    '0x404c524a21bdc049',
    '0x408635991c6a2e22',
  ],
};

describe('syntheticBars', () => {
  it('the first 1,000 bars equal the Rust walk of the smoke run, bit for bit', () => {
    const block = toBarBlock(syntheticBars(1_000, { spacingMs: SMOKE_SPACING_MS }));
    expect(fnv1a64(littleEndian(block))).toBe(SMOKE_DIGEST_1000);
    for (const [bar, row] of Object.entries(SMOKE_ROWS)) {
      const at = Number(bar) * 7;
      expect([...block.subarray(at, at + 7)].map(bits), `bar ${bar}`).toEqual(row);
    }
  });

  it('starts at 100 on the corpus clock and one minute apart by default', () => {
    const bars = syntheticBars(3);
    expect(bars[0]?.open).toBe(100);
    expect(bars.map((bar) => bar.openTime)).toEqual([
      CORPUS_START_MS,
      CORPUS_START_MS + CORPUS_SPACING_MS,
      CORPUS_START_MS + 2 * CORPUS_SPACING_MS,
    ]);
    expect(bars.map((bar) => bar.closeTime - bar.openTime)).toEqual([60_000, 60_000, 60_000]);
  });

  it('opens each bar at the close before it and keeps the body inside the wicks', () => {
    const bars = syntheticBars(2_000);
    bars.forEach((bar, index) => {
      if (index > 0) expect(bar.open).toBe(bars[index - 1]?.close);
      expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open, bar.close));
      expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open, bar.close));
      expect(bar.close).toBeGreaterThanOrEqual(1);
      expect(bar.volume).toBeGreaterThanOrEqual(100);
      expect(bar.volume).toBeLessThan(1_000);
    });
  });

  it('is a prefix of any longer run and the same on every call', () => {
    expect(syntheticBars(50)).toEqual(syntheticBars(200).slice(0, 50));
    expect(syntheticBars(0)).toEqual([]);
  });
});

describe('Lcg and fnv1a64', () => {
  it('draws the top 53 bits of the stepped state', () => {
    // State 0 steps to the increment, 1442695040888963407; its top 53 bits over 2^53.
    const random = new Lcg(0n);
    expect(random.next()).toBe(Number(1_442_695_040_888_963_407n >> 11n) / 2 ** 53);
    const draws = Array.from({ length: 1_000 }, () => random.next());
    expect(draws.every((draw) => draw >= 0 && draw < 1)).toBe(true);
  });

  it('hashes as FNV-1a 64 does', () => {
    // The reference vectors of the FNV specification.
    expect(fnv1a64([])).toBe(0xcbf2_9ce4_8422_2325n);
    expect(fnv1a64(utf8Bytes('a'))).toBe(0xaf63_dc4c_8601_ec8cn);
    expect(fnv1a64(utf8Bytes('foobar'))).toBe(0x8594_4171_f739_67e8n);
  });

  it('encodes UTF-8 as Rust strings hold it', () => {
    expect(utf8Bytes('A')).toEqual([0x41]);
    expect(utf8Bytes('é')).toEqual([0xc3, 0xa9]);
    expect(utf8Bytes('€')).toEqual([0xe2, 0x82, 0xac]);
    expect(utf8Bytes('𝄞')).toEqual([0xf0, 0x9d, 0x84, 0x9e]);
  });
});

describe('SyntheticSecurityData', () => {
  const chart = syntheticBars(10);
  const data = SyntheticSecurityData.over(chart);

  it('covers the chart from 500 bars before it to its last bar', () => {
    const bars = data.klines({ symbol: 'BINANCE:ETHUSDT', interval: 60 }) ?? [];
    expect(bars).toHaveLength(SECURITY_HISTORY_BARS + chart.length);
    expect(bars[0]?.openTime).toBe(CORPUS_START_MS - SECURITY_HISTORY_BARS * 60_000);
    expect(bars.at(-1)?.openTime).toBe(chart.at(-1)?.openTime);
    expect(bars.every((bar) => bar.closeTime === bar.openTime + 60_000)).toBe(true);
    expect(bars[0]?.open).toBe(100);
  });

  it('walks each symbol its own way, the same way every time', () => {
    const eth = data.klines({ symbol: 'ETHUSDT', interval: 3_600 });
    expect(eth).toEqual(data.klines({ symbol: 'ETHUSDT', interval: 3_600 }));
    expect(eth).not.toEqual(data.klines({ symbol: 'SOLUSDT', interval: 3_600 }));
    // A walk seeded with the symbol's hash, not the chart's seed.
    const seeded = new Lcg(fnv1a64(utf8Bytes('ETHUSDT')));
    const close = Math.max(100 * (1 + (seeded.next() - 0.5) * 0.04), 1);
    expect(eth?.[0]?.close).toBe(close);
  });

  it('has nothing under a millisecond and truncates lengths as Rust casts them', () => {
    expect(data.klines({ symbol: 'X', interval: 0 })).toBeNull();
    expect(data.klines({ symbol: 'X', interval: 0.0005 })).toBeNull();
    expect(data.klines({ symbol: 'X', interval: Number.NaN })).toBeNull();
    // 1.5 ms is cut to 1 ms: 500 bars of history and the 11 milliseconds of a 0 to 10 range.
    const bars = new SyntheticSecurityData(0, 10).klines({ symbol: 'X', interval: 0.0015 }) ?? [];
    expect(bars).toHaveLength(SECURITY_HISTORY_BARS + 11);
    expect(bars.map((bar) => bar.closeTime - bar.openTime).every((length) => length === 1)).toBe(
      true,
    );
  });

  it('answers a bridge request with a bar block', async () => {
    const block = await data.candles({
      symbol: 'ETHUSDT',
      intervalSeconds: 3_600,
      timeframe: '1h',
      recentBars: 0,
      span: null,
    });
    expect(block).toEqual(toBarBlock(data.klines({ symbol: 'ETHUSDT', interval: 3_600 }) ?? []));
    expect(
      await data.candles({
        symbol: 'ETHUSDT',
        intervalSeconds: 0.0001,
        timeframe: null,
        recentBars: 0,
        span: null,
      }),
    ).toBeNull();
  });

  it('refuses a range of no bars', () => {
    expect(() => SyntheticSecurityData.over([])).toThrow(RangeError);
  });
});
