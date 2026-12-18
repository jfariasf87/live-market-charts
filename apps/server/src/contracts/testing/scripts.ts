import type { Script } from '@md/protocol/pine';
import type { ScriptRepository } from '../repositories/scripts.ts';
import type { Draft, StoreResult } from '../store.ts';
import { ok } from '../store.ts';
import { MemoryDocumentStore } from './documents.ts';
import { unavailable } from './shared.ts';

/** The script library in memory; `fault` refuses every write. */
export class MemoryScriptRepository
  extends MemoryDocumentStore<Script>
  implements ScriptRepository
{
  #seeded = false;

  constructor() {
    super('script');
  }

  seedOnce(demos: readonly Draft<Script>[]): StoreResult<boolean> {
    if (this.fault !== undefined) return unavailable(this.fault);
    if (this.#seeded) return ok(false);
    for (const demo of demos) this.insert(demo);
    this.#seeded = true;
    return ok(true);
  }
}
