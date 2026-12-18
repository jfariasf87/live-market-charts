// The sign-in limiter on a manual clock: five tries a network and fifty in all per 15 minutes,
// counted from when they start, and never the owner's network locked out by strangers.
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../contracts/testing/clock.ts';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_MAX_FAILURES_OVERALL,
  LOGIN_WINDOW_MS,
  LoginRateLimiter,
} from './rate-limit.ts';

const T0 = 1_700_000_000_000;

function setUp() {
  const clock = new ManualClock(T0);
  return { clock, limiter: new LoginRateLimiter(clock) };
}

describe('the sign-in limiter', () => {
  it('counts an attempt from its start, before anyone knows whether it was right', () => {
    const { limiter } = setUp();
    const together = Array.from({ length: 20 }, () => limiter.attempt('a').allowed);
    expect(together.filter(Boolean)).toHaveLength(LOGIN_MAX_FAILURES);
    expect(limiter.attempt('b')).toEqual({ allowed: true });
  });

  it('says how long to wait: until the oldest of the five is out of the window', async () => {
    const { clock, limiter } = setUp();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      expect(limiter.attempt('a').allowed).toBe(true);
      await clock.advance(1_000);
    }
    const retryAfterMs = LOGIN_WINDOW_MS - LOGIN_MAX_FAILURES * 1_000;
    expect(limiter.attempt('a')).toEqual({ allowed: false, retryAfterMs });
    // A refused attempt is not counted: waiting as told is enough.
    await clock.advance(retryAfterMs - 1);
    expect(limiter.attempt('a')).toEqual({ allowed: false, retryAfterMs: 1 });
    await clock.advance(1);
    expect(limiter.attempt('a')).toEqual({ allowed: true });
    expect(limiter.attempt('a')).toEqual({ allowed: false, retryAfterMs: 1_000 });
  });

  it('forgets the failures of a network that signed in, and no other’s', () => {
    const { limiter } = setUp();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      limiter.attempt('a');
      limiter.attempt('b');
    }
    limiter.succeeded('a');
    expect(limiter.attempt('a').allowed).toBe(true);
    expect(limiter.attempt('b').allowed).toBe(false);
  });

  it('stops many networks guessing together, but not one the owner is signed in from', async () => {
    const { clock, limiter } = setUp();
    for (let i = 0; i < LOGIN_MAX_FAILURES_OVERALL; i += 1) {
      expect(limiter.attempt(`stranger-${i}`).allowed).toBe(true);
    }
    expect(limiter.attempt('another')).toEqual({ allowed: false, retryAfterMs: LOGIN_WINDOW_MS });
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      expect(limiter.attempt('home', true)).toEqual({ allowed: true });
    }
    expect(limiter.attempt('home', true), 'its own limit holds').toMatchObject({ allowed: false });
    await clock.advance(LOGIN_WINDOW_MS);
    expect(limiter.attempt('another')).toEqual({ allowed: true });
  });
});
