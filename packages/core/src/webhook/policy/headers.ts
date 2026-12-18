// Ported from DegenView src/model/webhook/{mod.rs,policy.rs} (GPL-3.0-only).
import {
  MAX_HEADER_NAME_CHARS,
  MAX_HEADER_VALUE_CHARS,
  MAX_WEBHOOK_HEADERS,
} from '@md/protocol/webhook';

export interface WebhookHeaderInput {
  readonly id?: string | number | undefined;
  readonly name: string;
  readonly value: string;
}

export type WebhookHeaderError =
  | 'empty_name'
  | 'invalid_name'
  | 'name_too_long'
  | 'reserved'
  | 'duplicate'
  | 'invalid_value'
  | 'value_too_long';

export type WebhookSecretError = 'empty' | 'too_long' | 'control_characters';

export interface HeaderErrorEntry {
  readonly index: number;
  readonly id: string | number | undefined;
  readonly error: WebhookHeaderError;
}

export const MAXIMUM_HEADERS = MAX_WEBHOOK_HEADERS;
export const MAXIMUM_NAME_LENGTH = MAX_HEADER_NAME_CHARS;
export const MAXIMUM_VALUE_LENGTH = MAX_HEADER_VALUE_CHARS;
export const MAXIMUM_SECRET_LENGTH = 2048;

/**
 * Headers the app or the HTTP stack own. Letting a user override them could break the
 * body's Content-Type detection or the connection itself.
 */
export const RESERVED_HEADERS = [
  'content-type',
  'content-length',
  'host',
  'connection',
  'transfer-encoding',
  'expect',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
] as const;

const SENSITIVE_HEADER_WORDS = [
  'authorization',
  'key',
  'token',
  'secret',
  'auth',
  'password',
  'bearer',
] as const;

const RFC7230_TOKEN = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

/** Trims leading and trailing spaces and horizontal tabs only (preserving line breaks for validation). */
export function trimSpacesAndTabs(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && (raw[start] === ' ' || raw[start] === '\t')) {
    start++;
  }
  while (end > start && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) {
    end--;
  }
  return raw.slice(start, end);
}

function charCount(text: string): number {
  let count = 0;
  for (const _ of text) {
    count++;
  }
  return count;
}

function isHeaderValueChar(ch: string): boolean {
  const code = ch.codePointAt(0);
  if (code === undefined) return false;
  return code === 0x09 || (code >= 0x20 && code <= 0x7e);
}

function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) {
      return true;
    }
  }
  return false;
}

/** A row the user added but never filled in. It is ignored, not an error. */
export function isBlankHeader(header: WebhookHeaderInput): boolean {
  return header.name.trim().length === 0 && header.value.trim().length === 0;
}

export function validateHeaderName(raw: string): WebhookHeaderError | undefined {
  const name = trimSpacesAndTabs(raw);
  if (name.length === 0) {
    return 'empty_name';
  }
  if (charCount(name) > MAXIMUM_NAME_LENGTH) {
    return 'name_too_long';
  }
  if (!RFC7230_TOKEN.test(name)) {
    return 'invalid_name';
  }
  const reserved: readonly string[] = RESERVED_HEADERS;
  if (reserved.includes(name.toLowerCase())) {
    return 'reserved';
  }
  return undefined;
}

/**
 * Printable ASCII and tabs only: no line breaks (header injection) and nothing a server
 * might mis-decode. The check is made on the template and again after the secret is in.
 */
export function validateHeaderValue(raw: string): WebhookHeaderError | undefined {
  const value = trimSpacesAndTabs(raw);
  if (charCount(value) > MAXIMUM_VALUE_LENGTH) {
    return 'value_too_long';
  }
  for (const ch of value) {
    if (!isHeaderValueChar(ch)) {
      return 'invalid_value';
    }
  }
  return undefined;
}

/** The first problem with each row. Empty means every row is fine. */
export function headerErrors(headers: readonly WebhookHeaderInput[]): HeaderErrorEntry[] {
  const errors: HeaderErrorEntry[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index];
    if (header === undefined) continue;
    const problem = validateHeaderName(header.name) ?? validateHeaderValue(header.value);
    if (problem !== undefined) {
      errors.push({ index, id: header.id, error: problem });
      continue;
    }
    const key = header.name.trim().toLowerCase();
    if (seen.has(key)) {
      errors.push({ index, id: header.id, error: 'duplicate' });
    } else {
      seen.add(key);
    }
  }
  return errors;
}

export function headersAreValid(headers: readonly WebhookHeaderInput[]): boolean {
  return headers.length <= MAXIMUM_HEADERS && headerErrors(headers).length === 0;
}

export function validateSecret(secret: string): WebhookSecretError | undefined {
  if (secret.length === 0) {
    return 'empty';
  }
  if (charCount(secret) > MAXIMUM_SECRET_LENGTH) {
    return 'too_long';
  }
  if (hasControlChar(secret)) {
    return 'control_characters';
  }
  return undefined;
}

export function headerMessage(error: WebhookHeaderError): string {
  switch (error) {
    case 'empty_name':
      return 'Enter a header name.';
    case 'invalid_name':
      return 'Use letters, numbers and - _ . only.';
    case 'name_too_long':
      return `Header names are limited to ${MAXIMUM_NAME_LENGTH} characters.`;
    case 'reserved':
      return 'This header is set automatically.';
    case 'duplicate':
      return 'This header is already set.';
    case 'invalid_value':
      return 'Use plain letters, numbers and symbols (no line breaks).';
    case 'value_too_long':
      return `Header values are limited to ${MAXIMUM_VALUE_LENGTH} characters.`;
  }
}

export function secretMessage(error: WebhookSecretError): string {
  switch (error) {
    case 'empty':
      return 'Enter the secret.';
    case 'too_long':
      return `Secrets are limited to ${MAXIMUM_SECRET_LENGTH} characters.`;
    case 'control_characters':
      return "The secret can't contain line breaks or control characters.";
  }
}

/**
 * Whether a header of this name normally carries a credential, for the "save it as the
 * secret" nudge and redaction.
 */
export function looksSensitive(name: string): boolean {
  const lowered = name.toLowerCase();
  return SENSITIVE_HEADER_WORDS.some((word) => lowered.includes(word));
}
