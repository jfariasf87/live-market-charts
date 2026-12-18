// Tests for per-device draft persistence (`DraftStore`).
import { describe, expect, it } from 'vitest';
import { DRAFTS_STORAGE_KEY, DraftStore, OPEN_SCRIPT_STORAGE_KEY, parseDrafts } from './drafts.ts';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('DraftStore', () => {
  it('stores dirty drafts and removes them when edited back to saved text', () => {
    const storage = memoryStorage();
    const store = new DraftStore({ storage, now: () => 1_000 });
    const saved = '//@version=6\nindicator("A")\nplot(close)\n';
    const edited = '//@version=6\nindicator("A")\nplot(open)\n';

    expect(store.set('s1', edited, saved)).toBe(true);
    expect(store.has('s1')).toBe(true);
    expect(store.has('s1', saved)).toBe(true);
    expect(store.get('s1')).toBe(edited);
    expect(storage.getItem(DRAFTS_STORAGE_KEY)).not.toBeNull();

    // Restoring saved text clears the draft and removes the empty storage key.
    expect(store.set('s1', saved, saved)).toBe(true);
    expect(store.has('s1')).toBe(false);
    expect(store.get('s1')).toBeNull();
    expect(storage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();
  });

  it('survives opening another script and reloading the page', () => {
    const storage = memoryStorage();
    const first = new DraftStore({ storage, now: () => 500 });
    first.set('s1', 'draft one', 'saved one');
    first.set('s2', 'draft two', 'saved two');
    first.setOpenId('s2');

    // Simulate a full page reload with a fresh DraftStore over the same storage.
    const reloaded = new DraftStore({ storage, now: () => 900 });
    expect(reloaded.openId()).toBe('s2');
    expect(reloaded.get('s1')).toBe('draft one');
    expect(reloaded.get('s2')).toBe('draft two');

    reloaded.clear('s1');
    expect(reloaded.get('s1')).toBeNull();
    expect(reloaded.get('s2')).toBe('draft two');

    reloaded.setOpenId(null);
    expect(storage.getItem(OPEN_SCRIPT_STORAGE_KEY)).toBeNull();
  });

  it('prunes drafts for deleted script ids without touching live ones', () => {
    const storage = memoryStorage();
    const store = new DraftStore({ storage, now: () => 100 });
    store.set('keep', 'draft keep', 'saved keep');
    store.set('gone', 'draft gone', 'saved gone');

    store.prune(new Set(['keep']));
    expect(store.get('keep')).toBe('draft keep');
    expect(store.get('gone')).toBeNull();

    const afterReload = new DraftStore({ storage });
    expect(afterReload.get('keep')).toBe('draft keep');
    expect(afterReload.get('gone')).toBeNull();
  });

  it('drops corrupt storage entries safely', () => {
    expect(parseDrafts(null)).toEqual({});
    expect(parseDrafts('not json')).toEqual({});
    expect(parseDrafts('[]')).toEqual({});
    expect(
      parseDrafts(
        JSON.stringify({
          good: { source: 'ok', updatedAt: 10 },
          bad1: { source: 42, updatedAt: 10 },
          bad2: null,
        }),
      ),
    ).toEqual({ good: { source: 'ok', updatedAt: 10 } });
  });
});
