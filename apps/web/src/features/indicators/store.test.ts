// The legacy `localStorage` Pine instance list is handed to the first layout through the store's
// existing load path, and changes no longer write back to `localStorage`.
import { PINE_ENGINE, type PineInstanceConfig } from '@md/protocol/layout';
import { beforeEach, describe, expect, it } from 'vitest';
import { INSTANCES_STORAGE_KEY, readLegacyInstances, useIndicatorsStore } from './store.ts';

function sample(id: string): PineInstanceConfig {
  return {
    id,
    name: `Script ${id}`,
    source: '//@version=6\nindicator("S", overlay = true)\nplot(close)\n',
    inputs: {},
    styleOverrides: {},
    engine: PINE_ENGINE,
    visible: true,
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

beforeEach(() => {
  localStorage.clear();
  useIndicatorsStore.setState({ loaded: false, instances: [], favorites: [] });
});

describe('legacy Pine instances handoff', () => {
  it('reads stored instances through the store load path and ignores invalid items', () => {
    const valid = sample('one');
    localStorage.setItem(INSTANCES_STORAGE_KEY, JSON.stringify([valid, { bad: true }, valid]));
    expect(readLegacyInstances()).toEqual([valid]);
    expect(useIndicatorsStore.getState().loaded).toBe(true);
  });

  it('never writes instance changes back to localStorage', () => {
    const initial = [sample('a')];
    localStorage.setItem(INSTANCES_STORAGE_KEY, JSON.stringify(initial));
    expect(readLegacyInstances()).toEqual(initial);
    const updated = [sample('a'), sample('b')];
    useIndicatorsStore.getState().syncInstances(updated);
    expect(useIndicatorsStore.getState().instances).toEqual(updated);
    expect(JSON.parse(localStorage.getItem(INSTANCES_STORAGE_KEY) ?? '[]')).toEqual(initial);
  });
});
