import type { Script } from '@md/protocol/pine';
import type { DocumentStore, Draft, StoreResult } from '../store.ts';

/**
 * The script library, one document per script with its saved source (DegenView's
 * `store::scripts` and `LocalScript`). The list route sorts by name and drops the sources.
 */
export interface ScriptRepository extends DocumentStore<Script> {
  /**
   * Adds the demo scripts on first run (DegenView's `pine_studio::library::demos`): all of them,
   * once. Answers whether it added them; never again after the first time, even once the user has
   * deleted every one.
   */
  seedOnce(demos: readonly Draft<Script>[]): StoreResult<boolean>;
}
