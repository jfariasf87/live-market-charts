// Ported from DegenView src/ui/kit/autosave.rs (`Autosave`: a typed value is saved after a pause,
// and at once when its field is left) (GPL-3.0-only).
// How the settings page saves: each control writes its one field with `PATCH /settings` when it
// changes (a typed value after a pause), and the answer goes in the settings query's cache. What
// the person chose shows from the moment they choose it: a write that fails says so beside its
// control and keeps the choice, with a way to send it again; putting a field back to its default
// writes `null`. Framework-free over the write, the cache and a timer, so its rules are tested
// without a page.
import {
  SETTINGS_DEFAULTS,
  type Settings,
  type SettingsDocument,
  type SettingsPatch,
} from '@md/protocol/settings';
import type { Timer } from '../../ws/socket.ts';

/** How long typing must stop before a typed value is written (`Autosave::PAUSE`). */
export const TEXT_PAUSE_MS = 700;

/** A field of the settings document. */
export type SettingKey = keyof typeof SETTINGS_DEFAULTS;
/** What a field holds. */
export type SettingValue<K extends SettingKey> = Required<Settings>[K];

/** How a field's latest change went. */
export type FieldStatus =
  | { readonly kind: 'idle' }
  /** Typed, and waiting for the pause before it is written. */
  | { readonly kind: 'waiting' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved' }
  /** The write failed: `message` is written for the person; the choice is kept. */
  | { readonly kind: 'failed'; readonly message: string };

const IDLE: FieldStatus = { kind: 'idle' };

/** A choice the cache does not hold yet: a value, or `null` for the default. */
interface Chosen {
  readonly value: unknown;
}

interface Field {
  readonly chosen: Chosen | undefined;
  readonly status: FieldStatus;
}

interface Waiting {
  readonly value: unknown;
  readonly cancel: () => void;
}

export interface SettingsWriterOptions {
  /** Sends `PATCH /settings` with the patch and answers the document the server holds after it. */
  readonly write: (patch: SettingsPatch) => Promise<SettingsDocument>;
  /** The document the settings query holds now. */
  readonly cached: () => SettingsDocument | undefined;
  /** Puts an answered document in the settings query's cache. */
  readonly store: (document: SettingsDocument) => void;
  readonly timer: Timer;
  /** The words a failed write is shown with. */
  readonly describe: (error: unknown) => string;
}

/** The settings page's writes, field by field. */
export class SettingsWriter {
  readonly #options: SettingsWriterOptions;
  readonly #fields = new Map<SettingKey, Field>();
  /** The number of the latest write of each field: only its answer sets the field's status. */
  readonly #latest = new Map<SettingKey, number>();
  readonly #waiting = new Map<SettingKey, Waiting>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  constructor(options: SettingsWriterOptions) {
    this.#options = options;
  }

  /** Calls `listener` after every change of what the fields show; answers the unsubscribe. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** A number that changes with every change of what the fields show. */
  readonly version = (): number => this.#version;

  /** How the field's latest change went. */
  status(key: SettingKey): FieldStatus {
    return this.#fields.get(key)?.status ?? IDLE;
  }

  /** What the field shows: the choice the cache does not hold yet, else `saved`'s, else the default. */
  value<K extends SettingKey>(key: K, saved: Settings): SettingValue<K> {
    const chosen = this.#fields.get(key)?.chosen;
    const value = chosen === undefined ? saved[key] : chosen.value;
    return (value ?? SETTINGS_DEFAULTS[key]) as SettingValue<K>;
  }

  /** Writes `value` now. */
  choose<K extends SettingKey>(key: K, value: SettingValue<K>): void {
    this.#send(key, value);
  }

  /** Writes `value` once nothing more is typed for `TEXT_PAUSE_MS`; a later call replaces it. */
  later<K extends SettingKey>(key: K, value: SettingValue<K>): void {
    this.#waiting.get(key)?.cancel();
    const cancel = this.#options.timer(TEXT_PAUSE_MS, () => {
      this.#waiting.delete(key);
      this.#send(key, value);
    });
    this.#waiting.set(key, { value, cancel });
    this.#update(key, { chosen: this.#fields.get(key)?.chosen, status: { kind: 'waiting' } });
  }

  /** Forgets a value waiting for the pause: the text became no value, or the one saved. */
  cancel(key: SettingKey): void {
    const waiting = this.#waiting.get(key);
    if (waiting === undefined) return;
    waiting.cancel();
    this.#waiting.delete(key);
    this.#update(key, { chosen: this.#fields.get(key)?.chosen, status: IDLE });
  }

  /** Writes the value waiting for the pause now: its field was left. */
  now(key: SettingKey): void {
    const waiting = this.#waiting.get(key);
    if (waiting !== undefined) this.#send(key, waiting.value);
  }

  /** Writes every value waiting for the pause now: the page is being left. */
  flush(): void {
    for (const key of [...this.#waiting.keys()]) this.now(key);
  }

  /** Puts the field back to its default: writes `null`. */
  reset(key: SettingKey): void {
    this.#send(key, null);
  }

  /** Sends a failed choice again. */
  retry(key: SettingKey): void {
    const field = this.#fields.get(key);
    if (field?.status.kind === 'failed' && field.chosen !== undefined) {
      this.#send(key, field.chosen.value);
    }
  }

  #send(key: SettingKey, value: unknown): void {
    this.#waiting.get(key)?.cancel();
    this.#waiting.delete(key);
    const number = (this.#latest.get(key) ?? 0) + 1;
    this.#latest.set(key, number);
    const chosen: Chosen = { value };
    this.#update(key, { chosen, status: { kind: 'saving' } });
    const patch = { [key]: value } as SettingsPatch;
    this.#options.write(patch).then(
      (document) => {
        this.#keep(document);
        // A later write of the field is under way: its answer says how the field went.
        if (this.#latest.get(key) !== number) return;
        this.#update(key, { chosen: undefined, status: { kind: 'saved' } });
      },
      (error: unknown) => {
        if (this.#latest.get(key) !== number) return;
        this.#update(key, {
          chosen,
          status: { kind: 'failed', message: this.#options.describe(error) },
        });
      },
    );
  }

  /** Puts `document` in the cache unless the cache holds a later one already. */
  #keep(document: SettingsDocument): void {
    const cached = this.#options.cached();
    if (cached === undefined || document.revision >= cached.revision) this.#options.store(document);
  }

  #update(key: SettingKey, field: Field): void {
    this.#fields.set(key, field);
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }
}
