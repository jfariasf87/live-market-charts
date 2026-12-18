// Ported from DegenView src/model/webhook/{mod.rs,policy.rs} (GPL-3.0-only).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { urlEncode } from '../policy/index.ts';
import { buildRequest, escapeJsonStringContent } from '../request/index.ts';
import {
  deliverySucceeded,
  formatDeliveryLogLine,
  redact,
  redactRequest,
  redactUrl,
} from './index.ts';

describe('webhook redaction (DegenView mod.rs & policy.rs)', () => {
  it('redaction_keeps_scheme_and_host_and_hides_everything_else', () => {
    expect(redactUrl('https://example.com/hook/abc?token=s3cret#f')).toBe(
      'https://example.com/•••',
    );
    expect(redactUrl('https://user:pw@example.com:8443/')).toBe('https://example.com:8443/');
    expect(redactUrl('http://localhost:8080')).toBe('http://localhost:8080/');
    expect(redactUrl('http://h/?token=x')).toBe('http://h/•••');
    expect(redactUrl('https://[::1]:8443/x')).toBe('https://[::1]:8443/•••');
    expect(redactUrl('not a url')).toBe('•••');
    expect(redactUrl('')).toBe('•••');
    for (const secret of ['s3cret', 'pw', 'token']) {
      expect(redactUrl('https://user:pw@example.com/p?token=s3cret')).not.toContain(secret);
    }
  });

  it('log_lines_carry_only_ids_status_error_and_timing', () => {
    // Protocol uses snake_case WebhookDeliveryError (`http_failure` vs DegenView's `httpFailure`).
    const result = {
      endpointId: 42,
      durationSecs: 0.5,
      statusCode: 500,
      error: 'http_failure' as const,
    };
    expect(formatDeliveryLogLine(result)).toBe(
      'endpointID=42 status=500 error=http_failure duration=0.50',
    );
    expect(deliverySucceeded(result)).toBe(false);

    const ok = {
      endpointId: 1,
      durationSecs: 1.234,
      statusCode: 204,
      error: undefined,
    };
    expect(formatDeliveryLogLine(ok)).toBe('endpointID=1 status=204 duration=1.23');
    expect(deliverySucceeded(ok)).toBe(true);
  });
});

describe('redact and redactRequest', () => {
  it('redacts raw and URL-encoded occurrences of the secret from arbitrary text', () => {
    expect(redact('token=a b/c&d url=a%20b%2Fc%26d', 'a b/c&d')).toBe('token=••• url=•••');
    expect(redact('plain text', undefined)).toBe('plain text');
    expect(redact('plain text', '')).toBe('plain text');
    expect(redact('prefix $1\\0 suffix', '$1\\0')).toBe('prefix ••• suffix');
  });

  it('redacts a built request URL, sensitive headers, secret-bearing headers and body', () => {
    const built = buildRequest(
      {
        url: 'https://bot.example.com/hooks/{{secret}}?k={{secret}}',
        method: 'POST',
        headers: [
          { name: 'Authorization', value: 'Bearer {{secret}}' },
          { name: 'X-Custom', value: 'sig={{secret}}' },
          { name: 'X-Trace', value: 'trace-1' },
        ],
        bodyTemplate: '{"msg":"{{message}}"}',
        isJson: true,
      },
      's3cret/val',
      { message: 'echo s3cret/val' },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const redacted = redactRequest(built.request, 's3cret/val');
    expect(redacted.method).toBe('POST');
    expect(redacted.url).toBe('https://bot.example.com/•••');
    expect(redacted.headers).toEqual([
      { name: 'Authorization', value: '•••' },
      { name: 'X-Custom', value: 'sig=•••' },
      { name: 'X-Trace', value: 'trace-1' },
    ]);
    expect(redacted.body).toBe('{"msg":"echo •••"}');
    expect(redacted.contentType).toBe('application/json; charset=utf-8');
  });

  it('redacts the secret JSON-escaped, as a JSON body repeating it carries it', () => {
    const built = buildRequest(
      {
        url: 'https://bot.example.com/hooks?k={{secret}}',
        method: 'POST',
        headers: [],
        bodyTemplate: '{"msg":"{{message}}"}',
        isJson: true,
      },
      'ab"c\\d',
      { message: 'echo ab"c\\d' },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request.body).toBe('{"msg":"echo ab\\"c\\\\d"}');
    expect(redactRequest(built.request, 'ab"c\\d').body).toBe('{"msg":"echo •••"}');
    expect(redact('log: ab\\"c\\\\d', 'ab"c\\d')).toBe('log: •••');
  });

  it('property: redact(text, secret) never contains the secret or its URL-encoded form', () => {
    fc.assert(
      fc.property(fc.string(), fc.string({ minLength: 1, maxLength: 64 }), (text, secret) => {
        const encoded = urlEncode(secret);
        const input = `${text}${secret}${encoded}${text}`;
        const out = redact(input, secret);
        expect(out).not.toContain(secret);
        expect(out).not.toContain(encoded);
      }),
      { numRuns: 200 },
    );
  });

  it('property: a built request redacted form never contains the secret', () => {
    // Printable ASCII secrets (valid in both URLs and HTTP headers).
    const headerSafeSecret = fc
      .array(
        fc.integer({ min: 0x20, max: 0x7e }).map((code) => String.fromCharCode(code)),
        { minLength: 1, maxLength: 64 },
      )
      .map((chars) => chars.join(''));

    // Unicode secrets without control characters (valid in URLs).
    const urlOnlySecret = fc.string({ minLength: 1, maxLength: 64 }).filter((s) => {
      for (const ch of s) {
        const code = ch.codePointAt(0);
        if (code === undefined || code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
          return false;
        }
      }
      return true;
    });

    const urlTemplateArb = fc.constantFrom(
      'https://example.com/hook/{{secret}}',
      'https://example.com/hook?token={{secret}}',
      'https://example.com/hook/{{secret}}?k={{ Secret }}#{{SECRET}}',
      'http://127.0.0.1:8080/bridge?auth={{secret}}',
    );

    const methodArb = fc.constantFrom<'POST' | 'PUT'>('POST', 'PUT');

    // Case 1: URL + headers + body with any header-safe secret (even 1-char secrets).
    fc.assert(
      fc.property(
        urlTemplateArb,
        methodArb,
        headerSafeSecret,
        fc.string({ maxLength: 120 }),
        fc.boolean(),
        (url, method, secret, message, isJson) => {
          const built = buildRequest(
            {
              url,
              method,
              headers: [
                { name: 'Authorization', value: 'Bearer {{secret}}' },
                { name: 'X-Signature', value: 'v1={{secret}}' },
                { name: 'X-Static', value: 'static-value' },
              ],
              bodyTemplate: isJson ? '{"message":"{{message}}"}' : undefined,
              isJson,
            },
            secret,
            { message: `${message} ${secret}` },
          );
          expect(built.ok).toBe(true);
          if (!built.ok) return;

          const redacted = redactRequest(built.request, secret);
          const encoded = urlEncode(secret);

          expect(redacted.url).not.toContain(secret);
          expect(redacted.url).not.toContain(encoded);
          for (const h of redacted.headers) {
            expect(h.value).not.toContain(secret);
            expect(h.value).not.toContain(encoded);
          }
          expect(redacted.body).not.toContain(secret);
          expect(redacted.body).not.toContain(encoded);
          // With isJson the message, and the secret it repeats, is sent JSON-escaped.
          expect(redacted.body).not.toContain(escapeJsonStringContent(secret));
        },
      ),
      { numRuns: 200 },
    );

    // Case 2: URL-only endpoint with arbitrary Unicode secrets (including non-ASCII and '•').
    fc.assert(
      fc.property(
        urlTemplateArb,
        methodArb,
        urlOnlySecret,
        fc.string({ maxLength: 120 }),
        (url, method, secret, message) => {
          const built = buildRequest(
            {
              url,
              method,
              headers: [{ name: 'X-Trace', value: 'trace' }],
              isJson: false,
            },
            secret,
            { message },
          );
          expect(built.ok).toBe(true);
          if (!built.ok) return;

          const redacted = redactRequest(built.request, secret);
          const encoded = urlEncode(secret);

          expect(redacted.url).not.toContain(secret);
          expect(redacted.url).not.toContain(encoded);
          expect(redacted.body).not.toContain(secret);
          expect(redacted.body).not.toContain(encoded);
        },
      ),
      { numRuns: 200 },
    );

    // Case 3: Full serialized redacted view never contains realistic secrets (len >= 8).
    const realisticSecret = fc
      .array(
        fc.integer({ min: 0x21, max: 0x7e }).map((code) => String.fromCharCode(code)),
        { minLength: 8, maxLength: 64 },
      )
      .map((chars) => `sec_${chars.join('')}`);

    fc.assert(
      fc.property(
        urlTemplateArb,
        methodArb,
        realisticSecret,
        fc.string({ maxLength: 80 }),
        fc.boolean(),
        (url, method, secret, message, isJson) => {
          const built = buildRequest(
            {
              url,
              method,
              headers: [
                { name: 'Authorization', value: 'Bearer {{secret}}' },
                { name: 'X-Custom', value: 'tok={{secret}}' },
              ],
              bodyTemplate: isJson ? '{"content":"{{message}}"}' : '{{message}}',
              isJson,
            },
            secret,
            { message },
          );
          expect(built.ok).toBe(true);
          if (!built.ok) return;

          const serialized = JSON.stringify(redactRequest(built.request, secret));
          expect(serialized).not.toContain(secret);
          expect(serialized).not.toContain(urlEncode(secret));
        },
      ),
      { numRuns: 150 },
    );
  });
});
