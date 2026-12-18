// How a paper account's settings are saved as they are edited: each change writes the whole
// `PaperAccountSettings` with `PATCH /paper/accounts/:id` at the revision last read (a typed number
// after a pause in typing), one write at a time, so the next goes at the revision the last one
// answered. A write refused for an older revision reloads the account, drops the edits made to the
// older one, and says so; another failure keeps the edits, with Try again. Framework-free over the
// calls and a timer, so its rules are tested without a page.
import type { PaperAccount, PaperAccountSettings } from '@md/protocol/paper';
import type { Timer } from '../../ws/socket.ts';

/** How long typing must stop before a typed number is written. */
export const SETTINGS_PAUSE_MS = 700;

/** How the latest change went. */
export type PaperSettingsStatus =
  | { readonly kind: 'idle' }
  /** Typed, and waiting for the pause before it is written. */
  | { readonly kind: 'waiting' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved' }
  /** The write failed for another reason: `message` is for the person; the edits are kept. */
  | { readonly kind: 'failed'; readonly message: string }
  /** The account changed elsewhere: it was read again, and the edits went with the old one. */
  | { readonly kind: 'reloaded' };

export interface PaperSettingsWriterOptions {
  /** The account as the panel read it. */
  readonly account: PaperAccount;
  readonly write: (
    id: string,
    body: { readonly revision: number; readonly settings: PaperAccountSettings },
  ) => Promise<PaperAccount>;
  /** Reads the account again. */
  readonly reload: (id: string) => Promise<PaperAccount>;
  /** The server holds a new account: the panel reads its book again. */
  readonly changed: () => void;
  /** Whether a failure is the server refusing a write at an older revision. */
  readonly isConflict: (error: unknown) => boolean;
  readonly describe: (error: unknown) => string;
  readonly timer: Timer;
}

/** The writes of one account's settings while its sheet is open. */
export class PaperSettingsWriter {
  readonly #options: PaperSettingsWriterOptions;
  #account: PaperAccount;
  #settings: PaperAccountSettings;
  #status: PaperSettingsStatus = { kind: 'idle' };
  /** Bumped when a reload replaces the edits, so the fields show the account's again. */
  #generation = 0;
  #writing = false;
  /** An edit came while a write was out: it goes once that one is answered. */
  #again = false;
  #waiting: (() => void) | null = null;
  readonly #listeners = new Set<() => void>();
  #version = 0;

  constructor(options: PaperSettingsWriterOptions) {
    this.#options = options;
    this.#account = options.account;
    this.#settings = options.account.settings;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly version = (): number => this.#version;

  /** What the sheet shows: the edits, saved or not. */
  get settings(): PaperAccountSettings {
    return this.#settings;
  }

  get status(): PaperSettingsStatus {
    return this.#status;
  }

  get generation(): number {
    return this.#generation;
  }

  /** Changes the settings and writes them now. */
  change(update: (settings: PaperAccountSettings) => PaperAccountSettings): void {
    this.#settings = update(this.#settings);
    this.#send();
  }

  /** Changes the settings and writes them once nothing more is typed for the pause. */
  later(update: (settings: PaperAccountSettings) => PaperAccountSettings): void {
    this.#settings = update(this.#settings);
    this.#waiting?.();
    this.#waiting = this.#options.timer(SETTINGS_PAUSE_MS, () => {
      this.#waiting = null;
      this.#send();
    });
    this.#set({ kind: 'waiting' });
  }

  /** Writes what waits for the pause now: its field was left, or the sheet closed. */
  now(): void {
    if (this.#waiting !== null) this.#send();
  }

  /** Sends the edits again after a failure. */
  retry(): void {
    if (this.#status.kind === 'failed') this.#send();
  }

  #send(): void {
    this.#waiting?.();
    this.#waiting = null;
    if (this.#writing) {
      this.#again = true;
      return;
    }
    this.#writing = true;
    this.#set({ kind: 'saving' });
    const { id, revision } = this.#account;
    this.#options.write(id, { revision, settings: this.#settings }).then(
      (account) => {
        this.#writing = false;
        this.#account = account;
        this.#options.changed();
        if (this.#again) {
          this.#again = false;
          this.#send();
        } else this.#set({ kind: 'saved' });
      },
      (error: unknown) => {
        this.#writing = false;
        this.#again = false;
        if (this.#options.isConflict(error)) this.#reload(id);
        else this.#set({ kind: 'failed', message: this.#options.describe(error) });
      },
    );
  }

  #reload(id: string): void {
    this.#options.reload(id).then(
      (account) => {
        this.#account = account;
        this.#settings = account.settings;
        this.#generation += 1;
        this.#options.changed();
        this.#set({ kind: 'reloaded' });
      },
      (error: unknown) => this.#set({ kind: 'failed', message: this.#options.describe(error) }),
    );
  }

  #set(status: PaperSettingsStatus): void {
    this.#status = status;
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }
}
