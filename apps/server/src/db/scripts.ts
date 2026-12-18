// The script library, one document per script (DegenView keeps `LocalScript`s as files under
// `store::scripts`; here they are a document table like the rest).
import { Script } from '@md/protocol/pine';
import type { ScriptRepository } from '../contracts/repositories/scripts.ts';
import type { Draft, StoreResult } from '../contracts/store.ts';
import { ok } from '../contracts/store.ts';
import { SqliteDocumentStore } from './documents.ts';
import { readKeyed, SETTING_KEYS, writeKeyed } from './keyed.ts';
import { type Context, unavailable, write } from './rows.ts';

export class SqliteScriptRepository
  extends SqliteDocumentStore<Script>
  implements ScriptRepository
{
  constructor(context: Context) {
    super(context, 'script', Script);
  }

  seedOnce(demos: readonly Draft<Script>[]): StoreResult<boolean> {
    return write(this.context, 'script.seed', () => {
      if (this.holdsUnreadable()) return unavailable('unreadable');
      if (readKeyed(this.context.database, SETTING_KEYS.scriptsSeeded) !== undefined) {
        return ok(false);
      }
      for (const demo of demos) {
        const inserted = this.insertRow(demo);
        if (!inserted.ok) return inserted;
      }
      writeKeyed(this.context.database, SETTING_KEYS.scriptsSeeded, true, 0);
      return ok(true);
    });
  }
}
