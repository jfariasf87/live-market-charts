// The server's structured log, shaped so a pino logger is one.

/** Structured context of a log line: an id, a count, a market, an error under `err`. */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * One level's method: a message, or fields and then a message, as pino takes them. DegenView's
 * diagnostics are `eprintln!` lines of text; here the context goes in fields, never in the text.
 */
export interface LogMethod {
  (message: string): void;
  (fields: LogFields, message?: string): void;
}

/**
 * Where the server logs: pino's levels and `child`, so the pino logger S-02 configures (with
 * redaction) is passed as it is, and tests pass a recording one (`testing/logger.ts`).
 *
 * Secrets never reach it: no password, session token, API key, VAPID private key or vault value,
 * and no webhook URL or header once `{{secret}}` is substituted in. Log an id or the redacted
 * form instead. DegenView keeps secrets out of everything it stores or shows the same way: a
 * webhook delivery record holds no URL, payload or response, and `policy::redact` shows only a
 * URL's scheme and host. Redaction in the pino setup is a backstop, not the rule.
 */
export interface Logger {
  trace: LogMethod;
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
  fatal: LogMethod;
  /** A logger that adds `bindings` to every line (a module, a market, an alert id). */
  child(bindings: LogFields): Logger;
}
