import { afterEach, describe, expect, it } from 'vitest';
import { mediaList } from './media.ts';

const original = globalThis.matchMedia;
afterEach(() => {
  Object.assign(globalThis, { matchMedia: original });
});

/** A `matchMedia` that counts the lists it makes; each list matches while `state.dark` holds. */
function countingMatcher(state: { dark: boolean }) {
  const made: string[] = [];
  const match = (query: string) => {
    made.push(query);
    return {
      media: query,
      get matches() {
        return state.dark;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList;
  };
  return { made, match };
}

describe('mediaList', () => {
  it('makes one list a query, however often it is asked', () => {
    const { made, match } = countingMatcher({ dark: true });
    Object.assign(globalThis, { matchMedia: match });
    const first = mediaList('(prefers-color-scheme: dark)');
    expect(mediaList('(prefers-color-scheme: dark)')).toBe(first);
    expect(mediaList('(min-width: 1024px)')).not.toBe(first);
    expect(made).toEqual(['(prefers-color-scheme: dark)', '(min-width: 1024px)']);
  });

  it('reads the list as it is now, not as it was made', () => {
    const state = { dark: true };
    Object.assign(globalThis, { matchMedia: countingMatcher(state).match });
    expect(mediaList('(prefers-color-scheme: dark)')?.matches).toBe(true);
    state.dark = false;
    expect(mediaList('(prefers-color-scheme: dark)')?.matches).toBe(false);
  });

  it('asks a new matchMedia again', () => {
    const one = countingMatcher({ dark: true });
    Object.assign(globalThis, { matchMedia: one.match });
    mediaList('(pointer: coarse)');
    const two = countingMatcher({ dark: false });
    Object.assign(globalThis, { matchMedia: two.match });
    expect(mediaList('(pointer: coarse)')?.matches).toBe(false);
    expect(two.made).toEqual(['(pointer: coarse)']);
  });

  it('answers nothing where the page has no matchMedia', () => {
    Object.assign(globalThis, { matchMedia: undefined });
    expect(mediaList('(pointer: coarse)')).toBeUndefined();
  });
});
