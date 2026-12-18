// Pino logger configured with header/credential redaction plus the vault's dynamic redactor.
import pino, { type DestinationStream, type Logger as PinoLogger } from 'pino';
import type { ServerLogLevel } from '../config.ts';
import type { LogFields, Logger, LogMethod } from '../contracts/logger.ts';
import { REDACTED, type Redactor } from '../secrets/index.ts';

export const LOG_REDACT_PATHS: readonly string[] = [
  'authorization',
  'cookie',
  'cookies',
  'password',
  'currentPassword',
  'newPassword',
  'confirmation',
  'token',
  'secret',
  'apiKey',
  'masterKey',
  '*.authorization',
  '*.cookie',
  '*.cookies',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.confirmation',
  '*.token',
  '*.secret',
  '*.apiKey',
  '*.masterKey',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.headers.authorization',
  '*.headers.cookie',
  '*.headers["set-cookie"]',
];

export interface CreateLoggerOptions {
  readonly level?: ServerLogLevel;
  /** Returns the active vault redactor, if the vault has been loaded. */
  readonly getRedactor?: () => Redactor | undefined;
  /** Output destination; defaults to `process.stdout`. */
  readonly destination?: DestinationStream;
}

function wrapMethod(
  instance: PinoLogger,
  level: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal',
): LogMethod {
  return (first: string | LogFields, message?: string): void => {
    if (typeof first === 'string') {
      instance[level](first);
    } else if (message === undefined) {
      instance[level](first);
    } else {
      instance[level](first, message);
    }
  };
}

function wrapPino(instance: PinoLogger): Logger {
  return {
    trace: wrapMethod(instance, 'trace'),
    debug: wrapMethod(instance, 'debug'),
    info: wrapMethod(instance, 'info'),
    warn: wrapMethod(instance, 'warn'),
    error: wrapMethod(instance, 'error'),
    fatal: wrapMethod(instance, 'fatal'),
    child: (bindings: LogFields) => wrapPino(instance.child(bindings)),
  };
}

/**
 * Creates the server's structured `Logger` over pino.
 * Every serialized log line passes through pino's path redaction AND the vault's `redactor()`.
 */
export function createLogger(options?: CreateLoggerOptions): Logger {
  const target: DestinationStream = options?.destination ?? process.stdout;
  const getRedactor = options?.getRedactor;

  const scrubbingStream: DestinationStream = {
    write(chunk: string): void {
      const redact = getRedactor?.();
      target.write(redact === undefined ? chunk : redact(chunk));
    },
  };

  const instance = pino(
    {
      level: options?.level ?? 'info',
      redact: {
        paths: [...LOG_REDACT_PATHS],
        censor: REDACTED,
      },
    },
    scrubbingStream,
  );

  return wrapPino(instance);
}
