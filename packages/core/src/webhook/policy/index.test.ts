// Ported from DegenView src/model/webhook/{mod.rs,policy.rs} (GPL-3.0-only).
// Not ported from mod.rs: old_endpoint_rows_load_with_safe_defaults,
// an_unknown_method_falls_back_to_post_instead_of_dropping_the_endpoint and endpoints_round_trip.
// They test serde defaults for older stored rows; here the protocol schema is strict and there are
// no older rows to load.
import { describe, expect, it } from 'vitest';
import {
  addingParameter,
  applyPlacement,
  checkEndpoint,
  containsSecret,
  headerErrors,
  headerMessage,
  headersAreValid,
  isBlankHeader,
  looksSensitive,
  maskedUrl,
  movingToSecret,
  parseUrl,
  plainCredentialHeader,
  priceEventIsSendable,
  referencesSecret,
  replaceSecret,
  secretIsInAuthority,
  secretMessage,
  urlEncode,
  urlMessage,
  validateHeaderName,
  validateHeaderValue,
  validateSecret,
  validateTemplates,
  validateUrl,
  type WebhookHeaderInput,
} from './index.ts';

let nextId = 1;
function header(name: string, value: string): WebhookHeaderInput & { readonly id: number } {
  const id = nextId++;
  return { id, name, value };
}

describe('webhook model (DegenView mod.rs)', () => {
  it('blank_headers_are_recognised', () => {
    expect(isBlankHeader(header('  ', ' '))).toBe(true);
    expect(isBlankHeader(header('X', ''))).toBe(false);
    expect(isBlankHeader(header('', 'v'))).toBe(false);
  });
});

describe('webhook policy (DegenView policy.rs)', () => {
  it('urls_are_http_or_https_with_a_host_and_any_valid_port', () => {
    for (const ok of [
      'https://example.com/hook',
      'http://localhost:8080/x',
      'http://127.0.0.1:1',
      'http://192.168.1.10:65535/bridge',
      'https://[::1]:8443/hook',
      'HTTPS://Example.com',
      '  https://example.com/hook  ',
    ]) {
      expect(validateUrl(ok).ok, ok).toBe(true);
    }
    expect(validateUrl('ftp://example.com')).toEqual({
      ok: false,
      error: 'unsupported_scheme',
    });
    expect(validateUrl('javascript://x')).toEqual({
      ok: false,
      error: 'unsupported_scheme',
    });
    expect(validateUrl('file:///etc/passwd')).toEqual({
      ok: false,
      error: 'unsupported_scheme',
    });
    expect(validateUrl('http://host:0')).toEqual({
      ok: false,
      error: 'unsupported_port',
    });
    expect(validateUrl('http://host:70000')).toEqual({
      ok: false,
      error: 'unsupported_port',
    });
    expect(validateUrl('http://host:99999999999999999999')).toEqual({
      ok: false,
      error: 'unsupported_port',
    });
    for (const bad of [
      '',
      '   ',
      'example.com/hook',
      'http://',
      'http:///path',
      'https://exa mple.com',
      'https://x.com/a b',
      'http://host:abc',
    ]) {
      expect(validateUrl(bad), JSON.stringify(bad)).toEqual({
        ok: false,
        error: 'invalid_url',
      });
    }
  });

  it('url_parts_are_split_correctly', () => {
    const parsed = parseUrl('https://user:pw@Example.com:8443/a/b?x=1#frag');
    expect(parsed).toBeDefined();
    expect(parsed?.scheme).toBe('https');
    expect(parsed?.userinfo).toBe('user:pw');
    expect(parsed?.host).toBe('Example.com');
    expect(parsed?.port).toBe(8443);
    expect(parsed?.path).toBe('/a/b');
    expect(parsed?.query).toBe('x=1');
    expect(parsed?.fragment).toBe('frag');

    const bare = parseUrl('http://host');
    expect(bare).toBeDefined();
    expect([bare?.path, bare?.query, bare?.port]).toEqual(['', undefined, undefined]);

    expect(parseUrl('https://[2001:db8::1]:9/x')?.host).toBe('2001:db8::1');
  });

  it('header_names_follow_the_rfc_token_rule', () => {
    expect(validateHeaderName('X-API-Key')).toBeUndefined();
    expect(validateHeaderName('  Authorization ')).toBeUndefined();
    expect(validateHeaderName('')).toBe('empty_name');
    expect(validateHeaderName('Bad Name')).toBe('invalid_name');
    expect(validateHeaderName('X:Y')).toBe('invalid_name');
    expect(validateHeaderName('é')).toBe('invalid_name');
    expect(validateHeaderName('a'.repeat(65))).toBe('name_too_long');
    expect(validateHeaderName('a'.repeat(64))).toBeUndefined();
    for (const reserved of [
      'Content-Type',
      'content-length',
      'HOST',
      'Transfer-Encoding',
      'Keep-Alive',
      'TE',
    ]) {
      expect(validateHeaderName(reserved), reserved).toBe('reserved');
    }
  });

  it('header_values_are_printable_ascii_without_line_breaks', () => {
    expect(validateHeaderValue('Bearer abc.def~1')).toBeUndefined();
    expect(validateHeaderValue('tab\tok')).toBeUndefined();
    for (const bad of ['a\r\nX-Evil: 1', 'a\nb', 'naïve', 'emoji 🙂', '\u007f']) {
      expect(validateHeaderValue(bad), JSON.stringify(bad)).toBe('invalid_value');
    }
    expect(validateHeaderValue('v'.repeat(2049))).toBe('value_too_long');
    expect(validateHeaderValue('v'.repeat(2048))).toBeUndefined();
  });

  it('header_sets_are_checked_for_duplicates_and_count', () => {
    const ok = [header('A', '1'), header('B', '2')];
    expect(headersAreValid(ok)).toBe(true);

    const dup = [header('X-Key', '1'), header('x-key ', '2')];
    const errors = headerErrors(dup);
    expect(errors).toEqual([{ index: 1, id: dup[1]?.id, error: 'duplicate' }]);
    expect(headersAreValid(dup)).toBe(false);

    const eleven = Array.from({ length: 11 }, (_, n) => header(`H${n}`, 'v'));
    expect(headersAreValid(eleven)).toBe(false);
    expect(headersAreValid(eleven.slice(0, 10))).toBe(true);
    expect(headerErrors([header('', 'v')])).toHaveLength(1);
  });

  it('secrets_have_their_own_limits', () => {
    expect(validateSecret('')).toBe('empty');
    expect(validateSecret('a\nb')).toBe('control_characters');
    expect(validateSecret('a\u0000b')).toBe('control_characters');
    expect(validateSecret('s'.repeat(2049))).toBe('too_long');
    expect(validateSecret('ünïcode ok')).toBeUndefined();
    expect(secretMessage('empty')).toContain('Enter');
    // DegenView's copy names the product ("DegenView sets this header itself."); ours is
    // deliberately app-neutral.
    expect(headerMessage('reserved')).toContain('set automatically');
  });

  it('credential_looking_headers_are_flagged', () => {
    for (const name of ['Authorization', 'X-API-Key', 'x-auth-token', 'Proxy-Password']) {
      expect(looksSensitive(name), name).toBe(true);
    }
    expect(looksSensitive('Content-Language')).toBe(false);
    expect(looksSensitive('X-Trace')).toBe(false);
  });

  it('the_secret_token_forgives_spacing_and_case_but_nothing_else', () => {
    for (const ok of [
      '{{secret}}',
      '{{ secret }}',
      '{{Secret}}',
      '{{ SECRET\t}}',
      'a{{secret}}b',
    ]) {
      expect(containsSecret(ok), ok).toBe(true);
    }
    for (const no of [
      '{secret}',
      '{{secrets}}',
      '{{ sec ret }}',
      '{{secret}',
      'secret',
      '{{}}',
      '{{ secre',
    ]) {
      expect(containsSecret(no), no).toBe(false);
    }
    // Overlapping braces still find the real token.
    expect(containsSecret('{{{{secret}}')).toBe(true);
    expect(replaceSecret('a={{secret}}&b={{ Secret }}', 'X')).toBe('a=X&b=X');
    expect(replaceSecret('{{{{secret}}', 'X')).toBe('{{X');
  });

  it('replacement_is_literal', () => {
    expect(replaceSecret('{{secret}}', '$1\\0{{secret}}')).toBe('$1\\0{{secret}}');
    expect(replaceSecret('no token', 'x')).toBe('no token');
    expect(replaceSecret('é{{secret}}é', 'S')).toBe('éSé');
  });

  it('url_encoding_escapes_everything_but_the_unreserved_set', () => {
    expect(urlEncode('AZaz09-._~')).toBe('AZaz09-._~');
    expect(urlEncode('a b/c?d&e=f#g+h%i')).toBe('a%20b%2Fc%3Fd%26e%3Df%23g%2Bh%25i');
    expect(urlEncode('é')).toBe('%C3%A9');
    expect(urlEncode('')).toBe('');
  });

  it('the_secret_may_not_sit_in_the_host_part', () => {
    for (const bad of [
      'https://{{secret}}.example.com/hook',
      'https://example.com:{{secret}}/hook',
      'https://user:{{secret}}@example.com/hook',
      '{{secret}}://example.com',
      'https://example.com{{secret}}',
    ]) {
      expect(secretIsInAuthority(bad), bad).toBe(true);
      expect(validateTemplates(bad, []), bad).toBe('secret_in_host');
    }
    for (const ok of [
      'https://example.com/{{secret}}',
      'https://example.com/hook?token={{secret}}',
      'https://example.com/#{{secret}}',
      'https://example.com?k={{secret}}',
    ]) {
      expect(secretIsInAuthority(ok), ok).toBe(false);
      expect(validateTemplates(ok, []), ok).toBeUndefined();
    }
  });

  it('the_preview_masks_the_secret', () => {
    expect(maskedUrl(' https://x.com/h?t={{ secret }} ')).toBe('https://x.com/h?t=••••••');
    expect(referencesSecret('https://x.com/{{secret}}', [])).toBe(true);
    expect(referencesSecret('https://x.com/', [header('A', '{{Secret}}')])).toBe(true);
    expect(referencesSecret('https://x.com/', [header('{{secret}}', 'v')])).toBe(false);
  });

  it('use_secret_shortcuts_are_idempotent', () => {
    const edit = applyPlacement({ kind: 'url_parameter', name: 'token' }, 'https://x.com/h', []);
    expect(edit.url).toBe('https://x.com/h?token={{secret}}');
    expect(edit.touchesHeaders).toBe(false);
    const again = applyPlacement({ kind: 'url_parameter', name: 'token' }, edit.url, []);
    expect(again.url).toBe(edit.url);

    expect(addingParameter('k', 'https://x.com/h?a=1')).toBe('https://x.com/h?a=1&k={{secret}}');
    expect(addingParameter('k', 'https://x.com/h?')).toBe('https://x.com/h?k={{secret}}');
    expect(addingParameter('k', 'https://x.com/h?a=1&')).toBe('https://x.com/h?a=1&k={{secret}}');
    expect(addingParameter('k', 'https://x.com/h#frag')).toBe('https://x.com/h?k={{secret}}#frag');
    expect(addingParameter('k', '')).toBe('');

    const bearer = applyPlacement({ kind: 'bearer_token' }, 'https://x.com', []);
    expect(bearer.headers).toHaveLength(1);
    expect(bearer.headers[0]?.value).toBe('Bearer {{secret}}');
    expect(bearer.touchesHeaders).toBe(true);
    const twice = applyPlacement({ kind: 'bearer_token' }, 'https://x.com', bearer.headers);
    expect(twice.headers).toEqual(bearer.headers);
    // An existing header of that name (any case) is repointed rather than duplicated.
    const existing = [{ name: 'authorization', value: 'Basic old' }];
    const replaced = applyPlacement({ kind: 'bearer_token' }, 'https://x.com', existing);
    expect(replaced.headers).toHaveLength(1);
    expect(replaced.headers[0]?.value).toBe('Bearer {{secret}}');

    const key = applyPlacement({ kind: 'api_key' }, 'https://x.com', []);
    expect([key.headers[0]?.name, key.headers[0]?.value]).toEqual(['X-API-Key', '{{secret}}']);

    const custom = applyPlacement({ kind: 'custom_header' }, 'https://x.com', []);
    expect(custom.headers).toHaveLength(1);
    expect(custom.headers[0]?.name).toBe('');
    const customTwice = applyPlacement({ kind: 'custom_header' }, 'https://x.com', custom.headers);
    expect(customTwice.headers).toHaveLength(1);
  });

  it('plain_credentials_can_be_moved_into_the_secret', () => {
    const headers = [
      header('X-Trace', 'abc'),
      header('Authorization', 'Bearer abc123'),
      header('X-API-Key', '{{secret}}'),
    ];
    const found = plainCredentialHeader(headers);
    expect(found).toBeDefined();
    expect(found?.name).toBe('Authorization');
    if (found !== undefined) {
      expect(movingToSecret(found)).toEqual(['abc123', 'Bearer {{secret}}']);
    }
    expect(movingToSecret(header('X-Token', 'raw-value'))).toEqual(['raw-value', '{{secret}}']);
    expect(movingToSecret(header('Authorization', 'basic dXNlcjpwdw=='))).toEqual([
      'dXNlcjpwdw==',
      'Basic {{secret}}',
    ]);
    expect(plainCredentialHeader(headers.slice(0, 1))).toBeUndefined();
    expect(plainCredentialHeader([header('Authorization', '  ')])).toBeUndefined();
  });

  it('messages_for_the_editor_never_echo_the_url', () => {
    expect(urlMessage('unsupported_scheme')).toContain('http');
    expect(urlMessage('unsupported_port')).toContain('65535');
    expect(urlMessage('secret_in_host')).toContain('host');
    expect(urlMessage('invalid_url')).toContain('https://example.com/hook');
  });

  it('only_fresh_live_triggers_with_delivery_on_may_be_sent', () => {
    const now = 1_000_000;
    const live = { origin: 'live' as const, at: now - 59_000 };
    expect(priceEventIsSendable(live, true, now)).toBe(true);
    expect(priceEventIsSendable({ origin: 'live', at: now - 60_000 }, true, now)).toBe(true);
    expect(priceEventIsSendable({ origin: 'live', at: now - 60_001 }, true, now)).toBe(false);
    expect(priceEventIsSendable(live, false, now)).toBe(false);
    expect(priceEventIsSendable({ origin: 'catch_up', at: now }, true, now)).toBe(false);
    expect(priceEventIsSendable({ origin: 'live', at: now + 5_000 }, true, now)).toBe(true);
  });
});

describe('checkEndpoint', () => {
  it('accepts valid endpoints with templates and headers', () => {
    expect(
      checkEndpoint({
        url: 'https://bot.example.com/hooks/tv?key={{secret}}',
        headers: [
          { name: 'Authorization', value: 'Bearer {{secret}}' },
          { name: 'X-Source', value: 'live-market-charts' },
        ],
      }),
    ).toEqual({ ok: true });
  });

  it('reports every policy violation with its webhook_* ErrorCode', () => {
    const cases: readonly [
      Parameters<typeof checkEndpoint>[0],
      (
        | 'webhook_invalid_url'
        | 'webhook_unsupported_scheme'
        | 'webhook_unsupported_port'
        | 'webhook_secret_in_host'
        | 'webhook_invalid_header'
      ),
    ][] = [
      [{ url: 'not-a-url', headers: [] }, 'webhook_invalid_url'],
      [{ url: 'ftp://example.com/hook', headers: [] }, 'webhook_unsupported_scheme'],
      [{ url: 'http://localhost:0/hook', headers: [] }, 'webhook_unsupported_port'],
      [{ url: 'https://{{secret}}.example.com/hook', headers: [] }, 'webhook_secret_in_host'],
      [
        {
          url: 'https://example.com/hook',
          headers: [{ name: 'Content-Type', value: 'text/plain' }],
        },
        'webhook_invalid_header',
      ],
      [
        {
          url: 'https://example.com/hook',
          headers: [
            { name: 'X-Key', value: '1' },
            { name: 'x-key', value: '2' },
          ],
        },
        'webhook_invalid_header',
      ],
      [
        {
          url: 'https://example.com/hook',
          headers: [{ name: 'X-Bad', value: 'line1\r\nX-Evil: 1' }],
        },
        'webhook_invalid_header',
      ],
      [
        {
          url: 'https://example.com/hook',
          headers: Array.from({ length: 11 }, (_, i) => ({ name: `X-H${i}`, value: 'v' })),
        },
        'webhook_invalid_header',
      ],
    ];

    for (const [endpoint, expectedCode] of cases) {
      const result = checkEndpoint(endpoint);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(expectedCode);
        expect(result.detail.length).toBeGreaterThan(0);
        expect(result.detail).not.toContain('not-a-url');
        expect(result.detail).not.toContain('ftp://example.com/hook');
      }
    }
  });
});
