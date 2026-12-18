// Ported from DegenView src/store/mod.rs (GPL-3.0-only).
// DegenView's store tests, on this layer's equivalents: its document tables are read through a
// repository (`documents` is `list`), its whole-collection writes are the repositories' writes,
// and its `setting` table is `keyed.ts`. The inputs and expected values are DegenView's.
import { Script } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { readKeyed, removeKeyed, writeKeyed } from './keyed.ts';
import { temporaryStore } from './test/backends.ts';
import { script, value } from './test/fixtures.ts';

describe('DegenView store rules', () => {
  it('documents_round_trip_in_order', () => {
    const { store } = temporaryStore();
    const first = value(store.scripts.insert({ ...script, name: 'first' }));
    const second = value(store.scripts.insert({ ...script, name: 'second' }));
    const loaded = store.scripts.list();
    expect(loaded).toEqual([first, second]);
    expect(loaded.map((saved) => Script.parse(saved).name)).toEqual(['first', 'second']);
  });

  it('settings_round_trip_and_remove', () => {
    const { store } = temporaryStore();
    writeKeyed(store.database, 'window_frame', '42,42,800,600', 0);
    expect(readKeyed(store.database, 'window_frame')?.value).toBe('42,42,800,600');
    removeKeyed(store.database, 'window_frame');
    expect(readKeyed(store.database, 'window_frame')).toBeUndefined();
  });

  it('strict_setting_distinguishes_missing_and_unreadable', () => {
    const { store } = temporaryStore();
    expect(readKeyed(store.database, 'counter')).toBeUndefined();
    store.database.run("INSERT INTO setting (key, revision, value) VALUES ('counter', 0, 'bad')");
    expect(readKeyed(store.database, 'counter')).toEqual({ revision: 0, value: undefined });
  });

  it('undecodable_rows_are_skipped', () => {
    const { store } = temporaryStore();
    store.database.run(
      "INSERT INTO script (id, position, revision, payload) VALUES ('x', 0, 0, 'not json')",
    );
    expect(store.scripts.list()).toEqual([]);
  });

  it('replacing_documents_rolls_back_after_an_insert_error', () => {
    const { store } = temporaryStore();
    const original = value(store.scripts.insert({ ...script, name: 'Original' }));
    store.database.exec(
      `CREATE TRIGGER reject_bad_script BEFORE INSERT ON script
       WHEN json_extract(NEW.payload, '$.name') = 'Bad' BEGIN SELECT RAISE(ABORT, 'bad row'); END;`,
    );
    value(store.scripts.remove(original.id, 0));
    const replacement = [
      { ...script, name: 'New' },
      { ...script, name: 'Bad' },
    ];
    // Seeding writes several documents in one transaction, as `replace_documents` does.
    expect(store.scripts.seedOnce(replacement)).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'failed' },
    });
    expect(store.scripts.list()).toEqual([]);
  });

  it('replacing_documents_preserves_unreadable_rows', () => {
    const { store } = temporaryStore();
    store.database.run(
      "INSERT INTO script (id, position, revision, payload) VALUES ('old', 0, 0, 'not json')",
    );
    expect(store.scripts.seedOnce([])).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'unreadable' },
    });
    expect(store.database.get("SELECT payload FROM script WHERE id = 'old'")).toEqual({
      payload: 'not json',
    });
  });

  it('a_mid_transaction_failure_rolls_everything_back', () => {
    const { store } = temporaryStore();
    expect(() =>
      store.database.transaction(() => {
        writeKeyed(store.database, 'half.written', 'value', 0);
        throw new Error('QueryReturnedNoRows');
      }),
    ).toThrow('QueryReturnedNoRows');
    expect(readKeyed(store.database, 'half.written')).toBeUndefined();
  });
});
