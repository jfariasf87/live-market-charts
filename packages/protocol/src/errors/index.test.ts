import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ERROR_STATUS,
  ERROR_TITLES,
  ErrorCode,
  Problem,
  problemType,
  RETRYABLE_CODES,
} from './index.ts';

const roundTrip = (value: Problem) =>
  expect(Problem.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(value: unknown, path: (string | number)[]): void {
  const result = Problem.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const notFound: Problem = {
  type: '/problems/not_found',
  title: ERROR_TITLES.not_found,
  status: 404,
  detail: 'That watchlist no longer exists.',
  instance: '/api/watchlists/w_17',
  code: 'not_found',
};

describe('errors', () => {
  it('gives every code one status and one title', () => {
    expect(Object.keys(ERROR_STATUS).sort()).toEqual([...ERROR_CODES].sort());
    expect(Object.keys(ERROR_TITLES).sort()).toEqual([...ERROR_CODES].sort());
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    for (const code of ERROR_CODES) {
      expect(ERROR_STATUS[code], code).toBeGreaterThanOrEqual(400);
      expect(ERROR_STATUS[code], code).toBeLessThan(600);
    }
  });

  it('names the problem type after the code', () => {
    expect(problemType('revision_conflict')).toBe('/problems/revision_conflict');
    for (const code of RETRYABLE_CODES) expect(ErrorCode.parse(code)).toBe(code);
  });

  it('round-trips realistic problems', () => {
    roundTrip(notFound);
    roundTrip({
      type: '/problems/invalid_request',
      title: ERROR_TITLES.invalid_request,
      status: 400,
      code: 'invalid_request',
      issues: [
        { in: 'body', path: ['entries', 3, 'market', 'symbol'], message: 'Enter a symbol.' },
        { in: 'query', path: ['limit'], message: 'At most 5000.' },
      ],
    });
    roundTrip({
      type: '/problems/revision_conflict',
      title: ERROR_TITLES.revision_conflict,
      status: 409,
      code: 'revision_conflict',
      revision: 42,
    });
    roundTrip({
      type: '/problems/rate_limited',
      title: ERROR_TITLES.rate_limited,
      status: 429,
      detail: 'Try again in a minute.',
      code: 'rate_limited',
      retryAfterMs: 60_000,
    });
    roundTrip({
      type: '/problems/provider_rate_limited',
      title: ERROR_TITLES.provider_rate_limited,
      status: 503,
      code: 'provider_rate_limited',
      retryAfterMs: 6_000,
    });
  });

  it('refuses an unknown code', () => {
    refused({ ...notFound, code: 'gone' }, ['code']);
  });

  it('refuses a type that does not name the code', () => {
    refused({ ...notFound, type: 'about:blank' }, ['type']);
  });

  it('refuses a status that does not match the code', () => {
    refused({ ...notFound, status: 410 }, ['status']);
  });

  it('refuses issues on any code but invalid_request', () => {
    const issues = [{ in: 'params', path: ['id'], message: 'Not an id.' }];
    refused({ ...notFound, issues }, ['issues']);
  });

  it('refuses retryAfterMs on a code that is not retried', () => {
    refused({ ...notFound, retryAfterMs: 1_000 }, ['retryAfterMs']);
  });

  it('refuses a revision conflict without the revision, and a revision without the conflict', () => {
    const conflict = {
      type: '/problems/revision_conflict',
      title: 'Changed somewhere else',
      status: 409,
      code: 'revision_conflict',
    };
    refused(conflict, ['revision']);
    refused({ ...notFound, revision: 3 }, ['revision']);
  });
});
