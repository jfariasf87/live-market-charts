// The setup code itself: what it looks like, what typing of it is taken, and that it is shown once.
import { describe, expect, it } from 'vitest';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { SetupCode } from './setup-code.ts';

function setUp() {
  const logger = new RecordingLogger();
  return { logger, code: new SetupCode(logger) };
}

describe('the setup code', () => {
  it('is three groups of four, different each time, and written to the log once', () => {
    const { logger, code } = setUp();
    const shown = code.announce();
    expect(shown).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    expect(code.announce()).toBe(shown);
    expect(logger.entries).toHaveLength(1);
    expect(logger.entries[0]).toMatchObject({ level: 'warn' });
    expect(logger.entries[0]?.message).toContain(shown);
    expect(setUp().code.announce()).not.toBe(shown);
  });

  it('is taken however it is typed, and nothing else is', () => {
    const { code } = setUp();
    const shown = code.announce();
    expect(code.accepts(shown)).toBe(true);
    expect(code.accepts(` ${shown.toLowerCase().replaceAll('-', ' ')} `)).toBe(true);
    const lookalikes = shown.replaceAll('0', 'o').replaceAll('1', 'l');
    expect(code.accepts(lookalikes)).toBe(true);
    expect(code.accepts(undefined)).toBe(false);
    expect(code.accepts('')).toBe(false);
    expect(code.accepts(shown.slice(0, -1))).toBe(false);
    expect(code.accepts(`${shown}0`)).toBe(false);
    const other = shown.endsWith('A') ? 'B' : 'A';
    expect(code.accepts(`${shown.slice(0, -1)}${other}`)).toBe(false);
  });

  it('ends with the setup: the next first run has another', () => {
    const { logger, code } = setUp();
    const first = code.announce();
    code.end();
    expect(code.accepts(first)).toBe(false);
    expect(logger.entries).toHaveLength(2);
    expect(code.announce()).not.toBe(first);
  });
});
