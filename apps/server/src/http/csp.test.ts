// The pages' Content-Security-Policy, directive by directive: what it lets a value that ever
// reached the page as markup do (S6 of the 2026-11-24 review, and the stored-input review of
// 2026-11-27). The served header is checked to be this policy in `http.test.ts`.
import { describe, expect, it } from 'vitest';
import { CSP_HEADER } from './security.ts';
import { PINE_WORKER_CSP } from './static.ts';

/** A policy's directives by name, each with its sources in order. */
function directives(policy: string): Map<string, readonly string[]> {
  const parsed = new Map<string, readonly string[]>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name === undefined || name === '') continue;
    expect(parsed.has(name), `${name} is named once`).toBe(false);
    parsed.set(name, sources);
  }
  return parsed;
}

describe('the pages’ policy', () => {
  const policy = directives(CSP_HEADER);

  it.each([
    ['default-src', ["'self'"]],
    ['script-src', ["'self'"]],
    ['worker-src', ["'self'"]],
    ['connect-src', ["'self'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
  ])('sets %s to %j', (name, sources) => {
    expect(policy.get(name)).toEqual(sources);
  });

  it('names nothing more, and lets no inline or evaluated script and no blob worker in', () => {
    expect(policy.size).toBe(10);
    expect(CSP_HEADER).not.toMatch(/'unsafe-eval'|'unsafe-hashes'|'strict-dynamic'|\*/);
    expect(policy.get('script-src')).not.toContain("'unsafe-inline'");
    expect(policy.get('worker-src')).not.toContain('blob:');
  });

  it('lets the Pine worker alone eval, with no network and nothing else', () => {
    const worker = directives(PINE_WORKER_CSP);
    expect(worker).toEqual(
      new Map([
        ['default-src', ["'none'"]],
        ['script-src', ["'self'", "'unsafe-eval'"]],
        ['connect-src', ["'none'"]],
      ]),
    );
  });
});
