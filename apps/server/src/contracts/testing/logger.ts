import type { LogFields, Logger, LogMethod } from '../logger.ts';

/** pino's levels, lowest first. */
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/** One line a `RecordingLogger` was given, its bindings merged into `fields`. */
export interface LogEntry {
  readonly level: LogLevel;
  readonly fields: LogFields;
  readonly message?: string;
}

/** A `Logger` that keeps every line; its children add to the same `entries`. */
export class RecordingLogger implements Logger {
  readonly entries: LogEntry[];
  readonly #bindings: LogFields;
  readonly trace: LogMethod = (first: string | LogFields, message?: string) =>
    this.#log('trace', first, message);
  readonly debug: LogMethod = (first: string | LogFields, message?: string) =>
    this.#log('debug', first, message);
  readonly info: LogMethod = (first: string | LogFields, message?: string) =>
    this.#log('info', first, message);
  readonly warn: LogMethod = (first: string | LogFields, message?: string) =>
    this.#log('warn', first, message);
  readonly error: LogMethod = (first: string | LogFields, message?: string) =>
    this.#log('error', first, message);
  readonly fatal: LogMethod = (first: string | LogFields, message?: string) =>
    this.#log('fatal', first, message);

  constructor(bindings: LogFields = {}, entries: LogEntry[] = []) {
    this.#bindings = bindings;
    this.entries = entries;
  }

  child(bindings: LogFields): RecordingLogger {
    return new RecordingLogger({ ...this.#bindings, ...bindings }, this.entries);
  }

  #log(level: LogLevel, first: string | LogFields, message?: string): void {
    if (typeof first === 'string') {
      this.entries.push({ level, fields: { ...this.#bindings }, message: first });
    } else if (message === undefined) {
      this.entries.push({ level, fields: { ...this.#bindings, ...first } });
    } else {
      this.entries.push({ level, fields: { ...this.#bindings, ...first }, message });
    }
  }
}
