// Ported from DegenView src/model/webhook/policy.rs (GPL-3.0-only).
import { SECRET_PLACEHOLDER, type WebhookHeader } from '@md/protocol/webhook';
import { looksSensitive, type WebhookHeaderInput } from './headers.ts';

/** What the editor inserts. */
export const SECRET_TOKEN = SECRET_PLACEHOLDER;

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

const SECRET_WORD = 'secret';
const CREDENTIAL_PREFIXES = ['Bearer ', 'Token ', 'Basic '] as const;

/**
 * UTF-16 code unit ranges of every `{{secret}}` in `text`, tolerant of spacing and case
 * (`{{ Secret }}`), because it is typed by people, not generated.
 */
export function secretRanges(text: string): TextRange[] {
  const chars: { readonly offset: number; readonly ch: string }[] = [];
  let offset = 0;
  for (const ch of text) {
    chars.push({ offset, ch });
    offset += ch.length;
  }

  const ranges: TextRange[] = [];
  let index = 0;
  while (index < chars.length) {
    const current = chars[index];
    if (current !== undefined && text.startsWith('{{', current.offset)) {
      const end = matchSecret(text, chars, index + 2);
      if (end !== undefined) {
        const endEntry = chars[end];
        const endOffset = endEntry !== undefined ? endEntry.offset : text.length;
        ranges.push({ start: current.offset, end: endOffset });
        index = end;
        continue;
      }
    }
    index++;
  }
  return ranges;
}

/**
 * After `{{`: optional spaces, `secret` in any case, optional spaces, `}}`.
 * Returns the character index just past the closing braces.
 */
function matchSecret(
  text: string,
  chars: readonly { readonly offset: number; readonly ch: string }[],
  startIndex: number,
): number | undefined {
  let index = startIndex;
  while (index < chars.length) {
    const entry = chars[index];
    if (entry === undefined || !/\s/u.test(entry.ch)) break;
    index++;
  }
  for (const expected of SECRET_WORD) {
    const entry = chars[index];
    if (entry === undefined || entry.ch.toLowerCase() !== expected) {
      return undefined;
    }
    index++;
  }
  while (index < chars.length) {
    const entry = chars[index];
    if (entry === undefined || !/\s/u.test(entry.ch)) break;
    index++;
  }
  const closeEntry = chars[index];
  if (closeEntry === undefined) return undefined;
  return text.startsWith('}}', closeEntry.offset) ? index + 2 : undefined;
}

export function containsSecret(text: string): boolean {
  return secretRanges(text).length > 0;
}

/**
 * Replaces every placeholder with `replacement`, literally: nothing in the replacement
 * means anything special.
 */
export function replaceSecret(text: string, replacement: string): string {
  const ranges = secretRanges(text);
  if (ranges.length === 0) {
    return text;
  }
  let result = '';
  let cursor = 0;
  for (const range of ranges) {
    result += text.slice(cursor, range.start);
    result += replacement;
    cursor = range.end;
  }
  result += text.slice(cursor);
  return result;
}

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

function isUnreservedByte(byte: number): boolean {
  return (
    (byte >= 0x41 && byte <= 0x5a) || // A-Z
    (byte >= 0x61 && byte <= 0x7a) || // a-z
    (byte >= 0x30 && byte <= 0x39) || // 0-9
    byte === 0x2d || // -
    byte === 0x2e || // .
    byte === 0x5f || // _
    byte === 0x7e // ~
  );
}

/**
 * Percent-encodes `secret` for use inside a URL with the RFC 3986 unreserved set only
 * (`A-Z a-z 0-9 - . _ ~`), so one rule is right in a path segment, a query value or a
 * fragment: `/`, `?`, `&`, `=`, `#`, `+`, `%`, spaces and non-ASCII are all escaped.
 */
export function urlEncode(secret: string): string {
  let encoded = '';
  for (const byte of utf8Bytes(secret)) {
    if (isUnreservedByte(byte)) {
      encoded += String.fromCharCode(byte);
    } else {
      encoded += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return encoded;
}

/** Whether the placeholder sits in the scheme, user info, host or port — before the path. */
export function secretIsInAuthority(template: string): boolean {
  if (!containsSecret(template)) {
    return false;
  }
  // Without a scheme the URL policy reports the real problem.
  const schemeEnd = template.indexOf('://');
  if (schemeEnd === -1) {
    return false;
  }
  const scheme = template.slice(0, schemeEnd);
  const rest = template.slice(schemeEnd + 3);
  let authorityEnd = rest.length;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '/' || ch === '?' || ch === '#') {
      authorityEnd = i;
      break;
    }
  }
  return containsSecret(scheme) || containsSecret(rest.slice(0, authorityEnd));
}

/** Whether the URL or a header asks for the endpoint's secret. */
export function referencesSecret(url: string, headers: readonly WebhookHeaderInput[]): boolean {
  return containsSecret(url) || headers.some((header) => containsSecret(header.value));
}

/** The URL as the editor previews it: the secret shown as bullets, nothing sensitive. */
export function maskedUrl(template: string): string {
  return replaceSecret(template.trim(), '••••••');
}

// MARK: "Use secret…" shortcuts

export type SecretPlacement =
  /** Add `?name={{secret}}` (or `&name=…`) to the URL. */
  | { readonly kind: 'url_parameter'; readonly name: string }
  /** `Authorization: Bearer {{secret}}` */
  | { readonly kind: 'bearer_token' }
  /** `X-API-Key: {{secret}}` */
  | { readonly kind: 'api_key' }
  /** A new header whose name the user fills in. */
  | { readonly kind: 'custom_header' };

export interface PlacementEdit {
  readonly url: string;
  readonly headers: WebhookHeader[];
  /** Whether the change lands in the headers section, so the editor can open it. */
  readonly touchesHeaders: boolean;
}

/**
 * Each shortcut edits the URL or headers so a non-technical user never has to type
 * `{{secret}}`. Pure and idempotent: pressing one twice changes nothing the second time.
 */
export function applyPlacement(
  choice: SecretPlacement,
  url: string,
  headers: readonly WebhookHeader[],
): PlacementEdit {
  switch (choice.kind) {
    case 'url_parameter':
      return {
        url: addingParameter(choice.name, url),
        headers: headers.map((header) => ({ name: header.name, value: header.value })),
        touchesHeaders: false,
      };
    case 'bearer_token':
      return {
        url,
        headers: settingHeader('Authorization', `Bearer ${SECRET_TOKEN}`, headers),
        touchesHeaders: true,
      };
    case 'api_key':
      return {
        url,
        headers: settingHeader('X-API-Key', SECRET_TOKEN, headers),
        touchesHeaders: true,
      };
    case 'custom_header': {
      const alreadyThere = headers.some(
        (header) => header.name.trim().length === 0 && containsSecret(header.value),
      );
      const added = headers.map((header) => ({ name: header.name, value: header.value }));
      if (!alreadyThere) {
        added.push({ name: '', value: SECRET_TOKEN });
      }
      return {
        url,
        headers: added,
        touchesHeaders: true,
      };
    }
  }
}

/**
 * Appends the parameter before any `#fragment`, with `?` or `&` as the URL needs. A URL
 * that already uses the secret, or is empty, is returned unchanged.
 */
export function addingParameter(name: string, url: string): string {
  const trimmed = url.trim();
  if (trimmed.length === 0 || containsSecret(trimmed)) {
    return url;
  }
  const hashIndex = trimmed.indexOf('#');
  const base = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? '' : trimmed.slice(hashIndex);
  let separator: string;
  if (base.includes('?')) {
    separator = base.endsWith('?') || base.endsWith('&') ? '' : '&';
  } else {
    separator = '?';
  }
  return `${base}${separator}${name}=${SECRET_TOKEN}${fragment}`;
}

/**
 * Sets `name` (case-insensitively) if a header of that name exists, else appends it.
 * A header that already carries the secret is left as is.
 */
function settingHeader(
  name: string,
  value: string,
  headers: readonly WebhookHeader[],
): WebhookHeader[] {
  const result = headers.map((header) => ({ name: header.name, value: header.value }));
  const target = name.toLowerCase();
  const existing = result.find((header) => header.name.trim().toLowerCase() === target);
  if (existing !== undefined) {
    if (!containsSecret(existing.value)) {
      existing.value = value;
    }
  } else {
    result.push({ name, value });
  }
  return result;
}

/**
 * A header that looks like it carries a credential typed in plain, which would otherwise
 * be saved in the database instead of the secret store.
 */
export function plainCredentialHeader<T extends WebhookHeaderInput>(
  headers: readonly T[],
): T | undefined {
  return headers.find(
    (header) =>
      looksSensitive(header.name) &&
      header.value.trim().length > 0 &&
      !containsSecret(header.value),
  );
}

/**
 * Moves such a header's value into the secret: `Bearer abc` becomes secret `abc` and
 * value `Bearer {{secret}}`; anything else moves whole.
 */
export function movingToSecret(
  header: WebhookHeaderInput,
): readonly [secret: string, templateValue: string] {
  const value = header.value.trim();
  for (const prefix of CREDENTIAL_PREFIXES) {
    if (
      value.length >= prefix.length &&
      value.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
    ) {
      return [value.slice(prefix.length).trim(), `${prefix}${SECRET_TOKEN}`];
    }
  }
  return [value, SECRET_TOKEN];
}
