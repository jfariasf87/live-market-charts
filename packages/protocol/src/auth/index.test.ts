import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  LoginRequest,
  NewPassword,
  PASSWORD_MAX_CHARS,
  PASSWORD_MIN_CHARS,
  PasswordChange,
  routes,
  Session,
  SessionList,
  SetupRequest,
  SetupStatus,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;
const DAY = 86_400_000;

const phone: Session = {
  id: 's_phone',
  current: false,
  createdAt: T0 - 10 * DAY,
  lastSeenAt: T0 - DAY,
  expiresAt: T0 + 29 * DAY,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 Version/19.1 Safari/604.1',
  address: '100.101.102.103',
};
const desktop: Session = {
  id: 's_desk',
  current: true,
  createdAt: T0 - DAY,
  lastSeenAt: T0,
  expiresAt: T0 + 30 * DAY,
};
const password = 'correct horse battery';

describe('auth', () => {
  it('round-trips setup status, sessions and the session list', () => {
    roundTrip(SetupStatus, { needsSetup: true, needsCode: true });
    roundTrip(Session, phone);
    roundTrip(SessionList, { sessions: [desktop, phone] });
    roundTrip(LoginRequest, { password });
    roundTrip(SetupRequest, { password, confirmation: password });
    roundTrip(SetupRequest, { password, confirmation: password, code: 'ABCD-EFGH-JKMN' });
    const long = { password, confirmation: password, code: 'A'.repeat(65) };
    expect(SetupRequest.safeParse(long).success).toBe(false);
    roundTrip(PasswordChange, {
      currentPassword: password,
      newPassword: 'staple battery horse correct',
      confirmation: 'staple battery horse correct',
    });
  });

  it('counts a new password in characters, at both ends of its range', () => {
    const at = (length: number, unit = 'a') => unit.repeat(length);
    expect(NewPassword.safeParse(at(PASSWORD_MIN_CHARS)).success).toBe(true);
    expect(NewPassword.safeParse(at(PASSWORD_MAX_CHARS)).success).toBe(true);
    expect(NewPassword.safeParse(at(PASSWORD_MIN_CHARS - 1)).success).toBe(false);
    expect(NewPassword.safeParse(at(PASSWORD_MAX_CHARS + 1)).success).toBe(false);
    // An emoji is one character, though two UTF-16 units.
    expect(NewPassword.safeParse(at(PASSWORD_MIN_CHARS - 1, '🔑')).success).toBe(false);
    expect(NewPassword.safeParse(at(PASSWORD_MAX_CHARS, '🔑')).success).toBe(true);
    // Spaces count, and nothing is trimmed.
    expect(NewPassword.parse('  twelve chr ')).toBe('  twelve chr ');
  });

  it('refuses a setup whose confirmation does not match', () => {
    refused(SetupRequest, { password, confirmation: `${password}!` }, ['confirmation']);
  });

  it('refuses a short password at setup', () => {
    refused(SetupRequest, { password: 'short', confirmation: 'short' }, ['password']);
  });

  it('refuses a password change whose confirmation does not match', () => {
    const change = {
      currentPassword: password,
      newPassword: 'a new long password',
      confirmation: 'x',
    };
    refused(PasswordChange, change, ['confirmation']);
  });

  it('refuses a password change to the same password', () => {
    const change = { currentPassword: password, newPassword: password, confirmation: password };
    refused(PasswordChange, change, ['newPassword']);
  });

  it('refuses a session list without exactly one current session', () => {
    refused(SessionList, { sessions: [phone] }, ['sessions']);
    refused(SessionList, { sessions: [desktop, { ...phone, current: true }] }, ['sessions']);
  });

  it('accepts any non-empty password at sign-in, since the rules may have changed', () => {
    expect(LoginRequest.safeParse({ password: 'short' }).success).toBe(true);
    expect(LoginRequest.safeParse({ password: '' }).success).toBe(false);
  });

  it('opens only setup and sign-in to requests without a session', () => {
    expect(routes.setupStatus.auth).toBe(false);
    expect(routes.setup.auth).toBe(false);
    expect(routes.login.auth).toBe(false);
    const signedIn = [routes.logout, routes.session, routes.sessions, routes.revokeSession];
    for (const route of [...signedIn, routes.changePassword]) {
      expect('auth' in route).toBe(false);
    }
  });
});
