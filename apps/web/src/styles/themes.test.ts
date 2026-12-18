// The stylesheet's themes: Dark's and Light's tokens exactly as they were; VHS's, the tape's, warm
// and never blue, legible under its own scanlines and grain, with up and down apart for every
// colour vision, and the colours the chart paints the canvas in (`app/theme.ts`), a shared image's
// frame, the Pine editor's code and a compared market's line take in it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tagInk } from '@md/chart/theme';
import { describe, expect, it } from 'vitest';
import { chartPalette, comparePalette, seriesColors } from '../app/theme.ts';
import { syntaxColours } from '../features/pine-editor/editorTheme.ts';
import { sharePalette } from '../features/share/palette.ts';

// Read as written: the tests' bundler stands an empty module in for a stylesheet.
const css = readFileSync(resolve(import.meta.dirname, 'app.css'), 'utf8');

// MARK: Reading the stylesheet

/** The body of the first rule whose selector ends with `selector`, its comments taken out. */
function body(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`No rule ${selector}.`);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    if (css[index] === '}') depth -= 1;
    if (depth === 0) return css.slice(open + 1, index).replace(/\/\*[\s\S]*?\*\//g, '');
  }
  throw new Error(`The rule ${selector} never closes.`);
}

/** A rule's declarations, property to value, the value's spaces folded. */
function declarations(selector: string): Map<string, string> {
  const text = body(selector);
  const found = new Map<string, string>();
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    const char = text[index];
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if ((char === ';' || char === undefined) && depth === 0) {
      const part = text.slice(start, index).trim();
      start = index + 1;
      const colon = part.indexOf(':');
      if (colon > 0 && !part.startsWith('@')) {
        const value = part.slice(colon + 1).trim();
        found.set(part.slice(0, colon).trim(), value.replace(/\s+/g, ' ').replace(/\( /g, '('));
      }
    }
  }
  return found;
}

// MARK: Colours

type Rgb = readonly [number, number, number];

function rgb(red: number, green: number, blue: number): Rgb {
  return [red, green, blue];
}

/** Every colour written in `value`: hex, `rgb()`, and a token's bare `R G B`. */
function coloursIn(value: string): Rgb[] {
  const found: Rgb[] = [];
  for (const [, hex = ''] of value.matchAll(/#([0-9a-f]{6})\b/gi)) {
    const byte = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
    found.push(rgb(byte(0), byte(2), byte(4)));
  }
  for (const [, red, green, blue] of value.matchAll(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/g)) {
    found.push(rgb(Number(red), Number(green), Number(blue)));
  }
  const bare = /^(\d+) (\d+) (\d+)$/.exec(value);
  if (bare !== null) found.push(rgb(Number(bare[1]), Number(bare[2]), Number(bare[3])));
  return found;
}

/** The one colour written in `text`. */
function colour(text: string): Rgb {
  const [found] = coloursIn(text);
  if (found === undefined) throw new Error(`No colour in ${text}.`);
  return found;
}

function unpacked(color: number): Rgb {
  return rgb((color >>> 24) & 0xff, (color >>> 16) & 0xff, (color >>> 8) & 0xff);
}

/** The hue in degrees, or `null` for a grey, which has none to speak of. */
function hue([red, green, blue]: Rgb): number | null {
  const max = Math.max(red, green, blue);
  const span = max - Math.min(red, green, blue);
  if (span < 6) return null;
  const sector =
    max === red
      ? (green - blue) / span
      : max === green
        ? (blue - red) / span + 2
        : (red - green) / span + 4;
  return (sector * 60 + 360) % 360;
}

function linear(channel: number): number {
  const share = channel / 255;
  return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2's relative luminance. */
function luminance([red, green, blue]: Rgb): number {
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** WCAG 2's contrast ratio. */
function contrast(first: Rgb, second: Rgb): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** CIELAB's lightness, 0 to 100: how light a colour reads to the eye. */
function lightness(color: Rgb): number {
  const y = luminance(color);
  const f = y > 216 / 24_389 ? Math.cbrt(y) : (24_389 / 27 / 116) * y + 16 / 116;
  return 116 * f - 16;
}

/** `color` with `over` laid on it at `alpha`, as the browser composites them. */
function under(color: Rgb, over: Rgb, alpha: number): Rgb {
  const mix = (at: 0 | 1 | 2) => color[at] * (1 - alpha) + over[at] * alpha;
  return rgb(mix(0), mix(1), mix(2));
}

type Matrix = readonly (readonly [number, number, number])[];

/**
 * How a person with no red, green or blue cones sees a colour (Machado, Oliveira and Fernandes,
 * 2009, at full severity), in linear light.
 */
const VISIONS: Readonly<Record<string, Matrix>> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function seenWith(matrix: Matrix, color: Rgb): Rgb {
  const light = color.map(linear);
  const encode = (row: readonly [number, number, number]) => {
    const mixed = row.reduce((sum, weight, at) => sum + weight * (light[at] ?? 0), 0);
    const value = Math.min(Math.max(mixed, 0), 1);
    return 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
  };
  const [first, second, third] = matrix;
  if (first === undefined || second === undefined || third === undefined) return color;
  return rgb(encode(first), encode(second), encode(third));
}

// MARK: The tape

const BLACK = rgb(0, 0, 0);
const WHITE = rgb(255, 255, 255);
const tape = declarations('@utility tape-look');
const vhs = declarations('[data-theme="vhs"]');

/** A token's colour in the VHS theme. */
function token(name: string): Rgb {
  return colour(tape.get(name) ?? vhs.get(name) ?? '');
}

/** The layer over the app: the scanlines over the grain, at its opacity. */
const screen = declarations('.tape-screen');
const screenOpacity = Number(screen.get('opacity'));
/** How dark the scanlines make the rows they cover: their colour's alpha times the layer's. */
const scanAlpha =
  Number(/rgb\(0 0 0 \/ ([\d.]+)\)/.exec(tape.get('--tape-scanlines') ?? '')?.[1]) * screenOpacity;
/** The grain: the lamplight's cream at its filter's alpha, where the noise is thickest. */
const GRAIN = rgb(255, 242, 204);
const grainAlpha =
  Number(/0 0 0 ([\d.]+) 0'/.exec(tape.get('--tape-grain') ?? '')?.[1]) * screenOpacity;

/**
 * How far apart `ink` and `paper` read at their worst under the tape: on a scanline's row or
 * between two (an ink and the paper beside it share a row), with the grain on either or neither.
 */
function worstContrast(ink: Rgb, paper: Rgb): number {
  let worst = Number.POSITIVE_INFINITY;
  for (const scan of [0, scanAlpha]) {
    for (const [inkGrain, paperGrain] of [
      [0, 0],
      [grainAlpha, 0],
      [0, grainAlpha],
    ] as const) {
      const shown = (color: Rgb, grain: number) => under(under(color, GRAIN, grain), BLACK, scan);
      worst = Math.min(worst, contrast(shown(ink, inkGrain), shown(paper, paperGrain)));
    }
  }
  return worst;
}

/** WCAG 2's AA for text, which the chart's up and down meet too: the countdown is written in them. */
const AA = 4.5;

describe('Dark and Light', () => {
  it('keep their tokens exactly as they were', () => {
    const dark = {
      'color-scheme': 'dark',
      '--md-background': 'rgb(18 22 25)',
      '--md-chrome': 'rgb(24 29 32)',
      '--md-surface': 'rgb(20 26 28)',
      '--md-surface-selected': 'rgb(34 41 44)',
      '--md-border': 'rgb(44 53 57)',
      '--md-grid': 'rgb(36 44 48)',
      '--md-text': 'rgb(235 235 240)',
      '--md-text-secondary': 'rgb(152 152 157)',
      '--md-text-tertiary': 'rgb(98 98 102)',
      '--md-separator': 'rgb(44 53 57)',
      '--md-ink': '255 255 255',
      '--md-card-fill': 'rgb(var(--md-ink) / 0.043)',
      '--md-card-fill-hover': 'rgb(var(--md-ink) / 0.059)',
      '--md-control-fill': 'rgb(49 56 60)',
      '--md-selected-stroke': 'rgb(var(--md-ink) / 0.275)',
      '--md-shadow': '0 10px 32px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(var(--md-ink) / 0.08)',
      // Up and down read as text on Dark as they are (UX-1).
      '--md-up-ink': 'var(--md-up)',
      '--md-down-ink': 'var(--md-down)',
    };
    expect(Object.fromEntries(declarations('[data-theme="dark"]'))).toEqual(dark);
    expect(Object.fromEntries(declarations('  [data-theme="system"]'))).toEqual(dark);
    expect(Object.fromEntries(declarations('[data-theme="light"]'))).toEqual({
      'color-scheme': 'light',
      '--md-background': 'rgb(246 246 247)',
      '--md-chrome': 'rgb(236 236 238)',
      '--md-surface': 'rgb(255 255 255)',
      '--md-surface-selected': 'rgb(226 228 232)',
      '--md-border': 'rgb(208 209 213)',
      '--md-grid': 'rgb(236 237 240)',
      '--md-text': 'rgb(29 29 31)',
      '--md-text-secondary': 'rgb(110 110 115)',
      '--md-text-tertiary': 'rgb(170 170 175)',
      '--md-separator': 'rgb(218 219 222)',
      '--md-ink': '0 0 0',
      '--md-card-fill': 'rgb(var(--md-ink) / 0.027)',
      '--md-card-fill-hover': 'rgb(var(--md-ink) / 0.043)',
      '--md-control-fill': 'rgb(255 255 255)',
      '--md-selected-stroke': 'rgb(var(--md-ink) / 0.22)',
      '--md-shadow': '0 8px 28px rgb(0 0 0 / 0.14), 0 0 0 1px rgb(var(--md-ink) / 0.06)',
      // Light's own inks for up and down as text (UX-1): below.
      '--md-up-ink': 'rgb(10 104 58)',
      '--md-down-ink': 'rgb(176 28 36)',
    });
  });

  it('Light writes up and down in inks of its own, 4.5:1 or better on each of its surfaces', () => {
    const light = declarations('[data-theme="light"]');
    const state = declarations('\n:root');
    const of = (name: string): Rgb => colour(light.get(name) ?? '');
    const chrome = of('--md-chrome');
    const ink = colour(light.get('--md-ink') ?? '');
    const tint = Number(/\/ ([\d.]+)\)/.exec(state.get('--md-selected-tint') ?? '')?.[1]);
    expect(tint).toBeGreaterThan(0);
    const papers: Readonly<Record<string, Rgb>> = {
      '--md-surface': of('--md-surface'),
      '--md-background': of('--md-background'),
      '--md-chrome': chrome,
      '--md-surface-selected': of('--md-surface-selected'),
      // A selected row in the watchlist: the chrome under the selection's tint.
      'a selected row': under(chrome, ink, tint),
    };
    for (const name of ['--md-up-ink', '--md-down-ink']) {
      for (const [paper, behind] of Object.entries(papers)) {
        expect(contrast(of(name), behind), `${name} on ${paper}`).toBeGreaterThanOrEqual(AA);
      }
    }
    // DegenView's pair, which the fills keep, does not read there: 2:1 and 3.6:1 on white.
    expect(contrast(rgb(23, 201, 114), papers['--md-surface'] ?? WHITE)).toBeLessThan(2.2);
    expect(contrast(rgb(245, 72, 76), papers['--md-surface'] ?? WHITE)).toBeLessThan(AA);
    // Still a green and a red.
    expect(hue(of('--md-up-ink')) ?? 0).toBeGreaterThan(120);
    expect(hue(of('--md-up-ink')) ?? 0).toBeLessThan(170);
    expect(hue(of('--md-down-ink')) ?? 180).toBeGreaterThan(350);
  });

  it('text takes each theme’s ink for up and down; fills and borders keep the bright pair', () => {
    const theme = declarations('@theme inline');
    expect(theme.get('--text-color-up')).toBe('var(--md-up-ink)');
    expect(theme.get('--text-color-down')).toBe('var(--md-down-ink)');
    expect(theme.get('--color-up')).toBe('var(--md-up)');
    expect(theme.get('--color-down')).toBe('var(--md-down)');
    expect(vhs.get('--md-up-ink')).toBe('var(--md-up)');
    expect(vhs.get('--md-down-ink')).toBe('var(--md-down)');
  });

  it('prints the last price’s tag in what reads on its fill, in every theme: 4.5:1 or better', () => {
    for (const theme of ['dark', 'light', 'vhs'] as const) {
      const palette = chartPalette(theme);
      const { up, down } = seriesColors(theme);
      for (const fill of [up, down].map(unpacked)) {
        const css = `rgb(${fill.join(', ')})`;
        const print = tagInk(palette, css);
        expect(
          contrast(colour(print), fill),
          `${theme}: ${print} on ${css}`,
        ).toBeGreaterThanOrEqual(AA);
        // White on these fills is what failed: 2:1 on the green, 3.6:1 on the red.
        expect(contrast(WHITE, fill), `${theme}: white on ${css}`).toBeLessThan(AA);
      }
    }
  });

  it('keep their state colours: DegenView’s up, down and orange, and the ink’s washes', () => {
    const state = declarations('\n:root');
    const resolved = (name: string) => {
      const value = state.get(name) ?? '';
      const reference = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
      return reference === undefined ? value : state.get(reference);
    };
    expect(resolved('--md-up')).toBe('rgb(23 201 114)');
    expect(resolved('--md-down')).toBe('rgb(245 72 76)');
    expect(resolved('--md-caution')).toBe('rgb(255 159 10)');
    expect(state.get('--md-selected-tint')).toBe('rgb(var(--md-ink) / 0.11)');
    expect(state.get('--md-selected-tint-hover')).toBe('rgb(var(--md-ink) / 0.149)');
    expect(state.get('--md-hover')).toBe('rgb(var(--md-ink) / 0.06)');
    expect(state.get('--md-card-border')).toBe('rgb(var(--md-ink) / 0.118)');
    expect(state.get('--md-card-border-hover')).toBe('rgb(var(--md-ink) / 0.157)');
    expect(state.get('--md-well')).toBe('rgb(var(--md-ink) / 0.1)');
  });
});

describe('VHS', () => {
  it('is the tape’s look over the app, with up and down of its own', () => {
    expect(body('[data-theme="vhs"]')).toContain('@apply tape-look;');
    expect(tape.get('color-scheme')).toBe('dark');
    for (const name of ['--tape-font', '--tape-fringe', '--tape-scanlines', '--tape-grain']) {
      expect(tape.has(name), name).toBe(true);
    }
    expect(tape.has('--md-up'), 'the landing keeps DegenView’s').toBe(false);
  });

  it('is painted in the tape’s reds, yellows and browns, never blue: page and chart', () => {
    const written = [
      ...tape.values(),
      ...vhs.values(),
      ...declarations('[data-theme="vhs"] ::selection').values(),
      ...declarations('.tape-band').values(),
    ].flatMap(coloursIn);
    const palette = Object.entries(chartPalette('vhs')).filter(([key]) => key !== 'fontFamily');
    const chart = palette.map(([, value]) => colour(value));
    const { up, down, line } = seriesColors('vhs');
    const series = [up, down, line ?? 0].map(unpacked);
    expect(written.length).toBeGreaterThan(25);
    expect(chart).toHaveLength(10);
    for (const color of [...written, ...chart, ...series]) {
      const degrees = hue(color);
      if (degrees === null) continue;
      expect(degrees, `rgb(${color.join(' ')})`).toBeLessThanOrEqual(60);
    }
  });

  it('is the colours the chart paints: surface, ink, border, up and down', () => {
    const palette = chartPalette('vhs');
    expect(colour(palette.surface)).toEqual(token('--md-surface'));
    expect(colour(palette.text)).toEqual(token('--md-text'));
    expect(colour(palette.textSecondary)).toEqual(token('--md-text-secondary'));
    expect(colour(palette.border)).toEqual(token('--md-border'));
    expect(unpacked(seriesColors('vhs').up)).toEqual(token('--md-up'));
    expect(unpacked(seriesColors('vhs').down)).toEqual(token('--md-down'));
  });

  it('keeps text at WCAG AA under its scanlines and grain, on every surface', () => {
    expect(screen.get('background')).toBe('var(--tape-scanlines), var(--tape-grain)');
    expect(scanAlpha).toBeGreaterThan(0.05);
    expect(grainAlpha).toBeGreaterThan(0);
    for (const ink of ['--md-text', '--md-text-secondary', '--md-up', '--md-down']) {
      for (const paper of ['--md-background', '--md-chrome', '--md-surface', '--md-control-fill']) {
        const ratio = worstContrast(token(ink), token(paper));
        expect(ratio, `${ink} on ${paper}`).toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it('keeps the chart legible under them: its labels, its up and down, its tags', () => {
    const palette = chartPalette('vhs');
    const surface = colour(palette.surface);
    for (const ink of [palette.text, palette.textSecondary]) {
      expect(worstContrast(colour(ink), surface), ink).toBeGreaterThanOrEqual(AA);
    }
    const { up, down } = seriesColors('vhs');
    for (const fill of [up, down].map(unpacked)) {
      const named = `rgb(${fill.join(' ')})`;
      expect(worstContrast(fill, surface), named).toBeGreaterThanOrEqual(AA);
      // The last price's tag: the chart prints it in the palette's ink, or white, whichever reads.
      const print = Math.max(
        worstContrast(colour(palette.tagInk ?? ''), fill),
        worstContrast(WHITE, fill),
      );
      expect(print, `the tag on ${named}`).toBeGreaterThanOrEqual(AA);
    }
    const crosshairTag = colour(palette.crosshairTag ?? '');
    expect(worstContrast(WHITE, crosshairTag)).toBeGreaterThanOrEqual(AA);
    // The grid is faint but there: as far from the surface as Dark's is from its own.
    const dark = chartPalette('dark');
    expect(contrast(colour(palette.grid), surface)).toBeGreaterThanOrEqual(
      contrast(colour(dark.grid), colour(dark.surface)) - 0.02,
    );
  });

  it('keeps up and down apart in lightness for every colour vision', () => {
    const { up, down } = seriesColors('vhs');
    const [rising, falling] = [unpacked(up), unpacked(down)];
    expect(lightness(rising) - lightness(falling), 'full colour vision').toBeGreaterThanOrEqual(20);
    for (const [vision, matrix] of Object.entries(VISIONS)) {
      const apart = lightness(seenWith(matrix, rising)) - lightness(seenWith(matrix, falling));
      expect(apart, vision).toBeGreaterThanOrEqual(20);
    }
  });

  it('frames a shared image in the tape’s colours', () => {
    const frame = sharePalette('vhs');
    expect(colour(frame.background)).toEqual(token('--md-background'));
    expect(colour(frame.chrome)).toEqual(token('--md-chrome'));
    expect(colour(frame.surface)).toEqual(token('--md-surface'));
    expect(colour(frame.separator)).toEqual(token('--md-separator'));
    expect(colour(frame.text)).toEqual(token('--md-text'));
    expect(colour(frame.textSecondary)).toEqual(token('--md-text-secondary'));
    expect(colour(frame.textTertiary)).toEqual(token('--md-text-tertiary'));
  });

  it('writes the Pine editor’s code in warm colours, never blue, legible under the tape', () => {
    const surface = token('--md-surface');
    const roles = Object.entries(syntaxColours('vhs'));
    expect(roles.length).toBeGreaterThan(15);
    for (const [role, written] of roles) {
      const ink = colour(written);
      const degrees = hue(ink);
      // Reds, oranges, yellows and the greens beside them, and a rose; nothing from cyan to violet.
      expect(degrees === null || degrees < 120 || degrees > 330, `${role} ${written}`).toBe(true);
      expect(worstContrast(ink, surface), `${role} ${written}`).toBeGreaterThanOrEqual(AA);
    }
  });

  it('draws a newly compared market in warm colours, never blue, none the chart’s own', () => {
    const palette = comparePalette('vhs') ?? [];
    const { up, down, line } = seriesColors('vhs');
    const surface = token('--md-surface');
    expect(palette).toHaveLength(8);
    expect(new Set(palette).size, 'each its own').toBe(8);
    for (const packed of palette) {
      const drawn = unpacked(packed);
      const degrees = hue(drawn);
      expect(degrees === null || degrees <= 60 || degrees >= 330, `${drawn}`).toBe(true);
      // A line against the chart: WCAG's 3 to 1 for a graphic, under the tape at its worst.
      expect(worstContrast(drawn, surface), `${drawn}`).toBeGreaterThanOrEqual(3);
      expect([up, down, line]).not.toContain(packed);
    }
    expect(comparePalette('dark'), 'Dark and Light keep the chart’s own').toBeNull();
    expect(comparePalette('light')).toBeNull();
  });
});
