import { PineAlert, PriceAlert } from '@md/protocol/alert';
import { Layout } from '@md/protocol/layout';
import { Script } from '@md/protocol/pine';
import { Portfolio } from '@md/protocol/portfolio';
import { Watchlist } from '@md/protocol/watchlist';
import { WebhookEndpoint } from '@md/protocol/webhook';
import { describe, expect, it } from 'vitest';
import type { DocumentStore, Draft, Stored, Unrevisioned } from '../contracts/store.ts';
import type { Repositories } from './store.ts';
import { BACKENDS, type Faults, temporaryDataFile, type UnreadableIn } from './test/backends.ts';
import {
  endpoint,
  layout,
  pineAlert,
  portfolio,
  priceAlert,
  script,
  served,
  value,
  watchlist,
} from './test/fixtures.ts';

/** One kind of document, and how a suite reaches its store. */
interface Kind<T extends Stored> {
  readonly name: string;
  readonly store: (repositories: Repositories) => DocumentStore<T>;
  readonly unreadable: UnreadableIn;
  readonly draft: Draft<T>;
  readonly change: (document: T) => Unrevisioned<T>;
  readonly valid: (document: T) => void;
}

function kind<T extends Stored>(definition: Kind<T>): Kind<T> {
  return definition;
}

const KINDS = [
  kind({
    name: 'watchlists',
    store: (repositories) => repositories.watchlists,
    unreadable: { kind: 'watchlists' },
    draft: watchlist,
    change: (list) => ({ ...list, name: 'Watching', updatedAt: list.updatedAt + 1 }),
    valid: (list) => Watchlist.parse(list),
  }),
  kind({
    name: 'layouts',
    store: (repositories) => repositories.layouts,
    unreadable: { kind: 'layouts' },
    draft: layout,
    change: (saved) => ({ ...saved, autosave: !saved.autosave }),
    valid: (saved) => Layout.parse(saved),
  }),
  kind({
    name: 'scripts',
    store: (repositories) => repositories.scripts,
    unreadable: { kind: 'scripts' },
    draft: script,
    change: (saved) => ({ ...saved, name: `${saved.name} copy` }),
    valid: (saved) => Script.parse(saved),
  }),
  kind({
    name: 'price alerts',
    store: (repositories) => repositories.alerts.price,
    unreadable: { kind: 'priceAlerts' },
    draft: priceAlert,
    change: (alert) => ({ ...alert, state: 'paused' as const }),
    valid: (alert) => PriceAlert.parse(alert),
  }),
  kind({
    name: 'Pine alerts',
    store: (repositories) => repositories.alerts.pine,
    unreadable: { kind: 'pineAlerts' },
    draft: pineAlert,
    change: (alert) => ({ ...alert, state: 'paused' as const }),
    valid: (alert) => PineAlert.parse(alert),
  }),
  kind({
    name: 'webhook endpoints',
    store: (repositories) => repositories.webhooks,
    unreadable: { kind: 'webhooks' },
    draft: endpoint,
    change: (saved) => ({ ...saved, enabled: !saved.enabled }),
    valid: (saved) => WebhookEndpoint.parse(served(saved)),
  }),
  kind({
    name: 'portfolios',
    store: (repositories) => repositories.portfolio,
    unreadable: { kind: 'portfolios' },
    draft: portfolio,
    change: (saved) => ({ ...saved, archived: !saved.archived }),
    valid: (saved) => Portfolio.parse(saved),
  }),
] as const;

/** The rules every `DocumentStore` keeps, on one kind of document and one backend. */
function documentStoreRules<T extends Stored>(
  open: () => { store: DocumentStore<T>; faults: Faults },
  definition: Kind<T>,
): void {
  const { draft, change, valid } = definition;

  it('stores a draft under a new id at revision 0, valid as the protocol has it', () => {
    const { store } = open();
    const stored = value(store.insert(draft));
    expect(stored.revision).toBe(0);
    expect(stored.id).not.toBe('');
    valid(stored);
    expect(store.get(stored.id)).toEqual(stored);
    expect(store.list()).toEqual([stored]);
    expect(value(store.insert(draft)).id).not.toBe(stored.id);
  });

  it('hands out copies, and keeps none of what it was given', () => {
    const { store } = open();
    const given = structuredClone(draft);
    const stored = value(store.insert(given));
    const before = store.get(stored.id);
    Object.assign(given, { createdAt: 0 });
    Object.assign(stored, { createdAt: 0 });
    const read = store.get(stored.id);
    if (read !== undefined) Object.assign(read, { createdAt: 0 });
    expect(store.get(stored.id)).toEqual(before);
  });

  it('keeps fields this version does not know', () => {
    const { store } = open();
    const stored = value(store.insert({ ...draft, addedLater: { depth: 3 } }));
    expect(store.get(stored.id)).toMatchObject({ addedLater: { depth: 3 } });
    const updated = value(store.update({ ...change(stored), addedLater: [1, 2] }, 0));
    expect(store.get(stored.id)).toEqual(updated);
    expect(updated).toMatchObject({ addedLater: [1, 2] });
  });

  it('raises the revision on every update', () => {
    const { store } = open();
    const stored = value(store.insert(draft));
    const first = value(store.update(change(stored), 0));
    expect(first.revision).toBe(1);
    expect(first).toEqual({ ...change(stored), revision: 1 });
    valid(first);
    expect(value(store.update(change(first), 1)).revision).toBe(2);
    expect(store.get(stored.id)?.revision).toBe(2);
  });

  it('returns a revision conflict as a value and changes nothing', () => {
    const { store } = open();
    const stored = value(store.insert(draft));
    const current = value(store.update(change(stored), 0));
    expect(store.update(change(stored), 0)).toEqual({
      ok: false,
      error: { code: 'revision_conflict', revision: 1 },
    });
    expect(store.remove(stored.id, 0)).toEqual({
      ok: false,
      error: { code: 'revision_conflict', revision: 1 },
    });
    expect(store.get(stored.id)).toEqual(current);
  });

  it('refuses a document it does not hold', () => {
    const { store } = open();
    const stored = value(store.insert(draft));
    const missing = { ...change(stored), id: 'missing' };
    expect(store.update(missing, 0)).toEqual({ ok: false, error: { code: 'not_found' } });
    expect(store.remove('missing', 0)).toEqual({ ok: false, error: { code: 'not_found' } });
  });

  it('removes a document at the revision it was read at', () => {
    const { store } = open();
    const kept = value(store.insert(draft));
    const removed = value(store.insert(draft));
    expect(store.remove(removed.id, 0)).toEqual({ ok: true, value: undefined });
    expect(store.get(removed.id)).toBeUndefined();
    expect(store.list()).toEqual([kept]);
  });

  it('keeps insertion order through updates and removals', () => {
    const { store } = open();
    const first = value(store.insert(draft));
    const second = value(store.insert(draft));
    value(store.update(change(first), 0));
    const third = value(store.insert(draft));
    value(store.remove(second.id, 0));
    const fourth = value(store.insert(draft));
    expect(store.list().map((document) => document.id)).toEqual([first.id, third.id, fourth.id]);
  });

  it('refuses every write while a row cannot be read, and serves the rows it can read', () => {
    const { store, faults } = open();
    const stored = value(store.insert(draft));
    faults.unreadable(definition.unreadable);
    const refusal = { ok: false, error: { code: 'storage_unavailable', reason: 'unreadable' } };
    expect(store.insert(draft)).toEqual(refusal);
    expect(store.update(change(stored), 0)).toEqual(refusal);
    expect(store.remove(stored.id, 0)).toEqual(refusal);
    expect(store.list()).toEqual([stored]);
    expect(store.get(stored.id)).toEqual(stored);
    faults.heal();
    expect(value(store.update(change(stored), 0)).revision).toBe(1);
  });

  it('refuses every write while the disk fails, and serves what it holds', () => {
    const { store, faults } = open();
    const stored = value(store.insert(draft));
    faults.failWrites();
    const refusal = { ok: false, error: { code: 'storage_unavailable', reason: 'failed' } };
    expect(store.insert(draft)).toEqual(refusal);
    expect(store.update(change(stored), 0)).toEqual(refusal);
    expect(store.remove(stored.id, 0)).toEqual(refusal);
    expect(store.list()).toEqual([stored]);
    faults.heal();
    expect(value(store.update(change(stored), 0)).revision).toBe(1);
  });
}

for (const backend of BACKENDS) {
  describe(`${backend.name} document stores`, () => {
    for (const definition of KINDS) {
      describe(definition.name, () => {
        documentStoreRules(
          () => {
            const { repositories, faults } = backend.open();
            return { store: (definition.store as Kind<Stored>['store'])(repositories), faults };
          },
          definition as unknown as Kind<Stored>,
        );
      });
    }
  });
}

describe('SQLite document tables', () => {
  it('keep documents, their order and revisions across a restart', () => {
    const file = temporaryDataFile();
    const first = file.open();
    const main = value(first.layouts.insert(layout));
    const withExtra = { ...layout, name: 'ETH', extra: true };
    const other = value(first.layouts.insert(withExtra));
    value(first.layouts.update({ ...main, name: 'Main' }, 0));
    first.close();
    const reopened = file.open();
    expect(reopened.layouts.list()).toEqual([
      { ...main, name: 'Main', revision: 1 },
      { ...other, extra: true },
    ]);
    expect(reopened.layouts.update(main, 0)).toEqual({
      ok: false,
      error: { code: 'revision_conflict', revision: 1 },
    });
  });

  it('read a row a newer version wrote, valid JSON this schema refuses, as unreadable', () => {
    const file = temporaryDataFile();
    const store = file.open();
    const kept = value(store.layouts.insert(layout));
    const newer = JSON.stringify({ ...layout, charts: [{ chartType: 'hologram' }] });
    store.database.run(
      "INSERT INTO saved_view (id, position, revision, payload) VALUES ('newer', 9, 4, ?)",
      newer,
    );
    expect(store.layouts.list()).toEqual([kept]);
    expect(store.layouts.get('newer')).toBeUndefined();
    expect(store.layouts.update({ ...kept, name: 'X' }, 0)).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'unreadable' },
    });
    expect(store.layouts.remove('newer', 4)).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'unreadable' },
    });
    const row = store.database.get("SELECT revision, payload FROM saved_view WHERE id = 'newer'");
    expect(row).toEqual({ revision: 4, payload: newer });
  });

  it('refuse to store a document they could not read back, and log why', () => {
    const file = temporaryDataFile();
    const store = file.open();
    const broken = { ...layout, name: '' };
    expect(store.layouts.insert(broken)).toEqual({
      ok: false,
      error: { code: 'storage_unavailable', reason: 'failed' },
    });
    expect(store.layouts.list()).toEqual([]);
    const logged = file.logger.entries.find((entry) => entry.level === 'error');
    expect(logged?.fields).toMatchObject({ module: 'db', what: 'saved_view' });
    expect(logged?.fields.issues).toEqual([expect.stringMatching(/^name: /)]);
  });

  it('log a write the disk refused, and keep nothing of it', () => {
    const file = temporaryDataFile();
    const store = file.open();
    store.database.exec('PRAGMA query_only = 1');
    expect(store.scripts.insert(script).ok).toBe(false);
    expect(file.logger.entries.at(-1)).toMatchObject({
      level: 'error',
      fields: { what: 'script.insert', code: 8 },
      message: 'The database refused a write',
    });
    store.database.exec('PRAGMA query_only = 0');
    expect(store.scripts.list()).toEqual([]);
  });
});
