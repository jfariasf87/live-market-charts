// Signing in. One user and one password: first-run setup sets it, a sign-in opens a session held
// in an HTTP-only cookie, and every session can be listed and revoked. DegenView, a desktop app,
// has no equivalent; this is the minimal complete shape for a self-hosted server.
import { z } from 'zod';
import { EntityId, EpochMs } from '../base/index.ts';
import { IdParams } from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';

/** The session cookie: HTTP-only, `SameSite=Strict`, `Secure` when served over HTTPS. */
export const SESSION_COOKIE = 'md_session';

/** The shortest password setup or a change accepts, in characters (code points). */
export const PASSWORD_MIN_CHARS = 8;
/** The longest password accepted, in characters. */
export const PASSWORD_MAX_CHARS = 256;

const characters = (text: string) => [...text].length;

/**
 * A new password: `PASSWORD_MIN_CHARS` to `PASSWORD_MAX_CHARS` characters, any characters, spaces
 * included, taken as typed. Length is the only rule (NIST SP 800-63B: no composition rules).
 */
export const NewPassword = z
  .string()
  .refine(
    (password) => characters(password) >= PASSWORD_MIN_CHARS,
    `Use at least ${PASSWORD_MIN_CHARS} characters.`,
  )
  .refine(
    (password) => characters(password) <= PASSWORD_MAX_CHARS,
    `Use at most ${PASSWORD_MAX_CHARS} characters.`,
  );

/** A password typed to prove who you are: only bounded, so a wrong one is `invalid_credentials`. */
const TypedPassword = z
  .string()
  .min(1)
  .max(PASSWORD_MAX_CHARS * 4);

/**
 * Whether first-run setup is still to do (no password has been set), and whether it takes the setup
 * code from the server's log: it does from anywhere but a browser on the server's own computer.
 */
export const SetupStatus = z.object({ needsSetup: z.boolean(), needsCode: z.boolean() });
export type SetupStatus = z.infer<typeof SetupStatus>;

/** The longest setup code accepted, spaces and hyphens included. */
export const SETUP_CODE_MAX_CHARS = 64;

/**
 * The body of `POST /auth/setup`: the password, typed twice, and the setup code where
 * `SetupStatus.needsCode` says so (`invalid_setup_code` without it or with a wrong one). Accepted
 * once; afterwards it is `setup_already_done`. The response signs the browser in.
 */
export const SetupRequest = z
  .object({
    password: NewPassword,
    confirmation: z.string(),
    code: z.string().max(SETUP_CODE_MAX_CHARS).optional(),
  })
  .refine((request) => request.confirmation === request.password, {
    path: ['confirmation'],
    message: 'The passwords don’t match.',
  });
export type SetupRequest = z.infer<typeof SetupRequest>;

/**
 * The body of `POST /auth/login`. Fails with `invalid_credentials`, `setup_required`, or
 * `rate_limited` after repeated failures.
 */
export const LoginRequest = z.object({ password: TypedPassword });
export type LoginRequest = z.infer<typeof LoginRequest>;

/** One signed-in browser. */
export const Session = z.object({
  id: EntityId,
  /** Whether this is the session of the request that asked. */
  current: z.boolean(),
  createdAt: EpochMs,
  /** The last request it made. */
  lastSeenAt: EpochMs,
  /** When it ends unless used again; each request moves it on. */
  expiresAt: EpochMs,
  /** The `User-Agent` it signed in with, which the list turns into "Safari on iPhone". */
  userAgent: z.string().min(1).max(512).optional(),
  /** The client address the server saw when it signed in. */
  address: z.string().min(1).max(64).optional(),
});
export type Session = z.infer<typeof Session>;

/** Every open session, newest sign-in first; the asker's own is among them. */
export const SessionList = z.object({
  sessions: z
    .array(Session)
    .refine(
      (sessions) => sessions.filter((session) => session.current).length === 1,
      'exactly one session is the current one',
    ),
});
export type SessionList = z.infer<typeof SessionList>;

/**
 * The body of `POST /auth/password`. Fails with `invalid_credentials` when `currentPassword` is
 * wrong, and `rate_limited` after repeated failures. A change signs out every other session.
 */
export const PasswordChange = z
  .object({ currentPassword: TypedPassword, newPassword: NewPassword, confirmation: z.string() })
  .superRefine((change, ctx) => {
    if (change.confirmation !== change.newPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmation'],
        message: 'The passwords don’t match.',
      });
    }
    if (change.newPassword === change.currentPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['newPassword'],
        message: 'Choose a password you aren’t using now.',
      });
    }
  });
export type PasswordChange = z.infer<typeof PasswordChange>;

export const routes = defineRoutes({
  setupStatus: { method: 'GET', path: '/auth/setup', response: SetupStatus, auth: false },
  setup: {
    method: 'POST',
    path: '/auth/setup',
    body: SetupRequest,
    response: Session,
    auth: false,
  },
  login: {
    method: 'POST',
    path: '/auth/login',
    body: LoginRequest,
    response: Session,
    auth: false,
  },
  /** Ends the current session and clears its cookie. */
  logout: { method: 'POST', path: '/auth/logout', response: null },
  session: { method: 'GET', path: '/auth/session', response: Session },
  sessions: { method: 'GET', path: '/auth/sessions', response: SessionList },
  /** Revokes one session; its sockets close with `WS_CLOSE.unauthenticated`. Revoking the current one signs out. */
  revokeSession: { method: 'DELETE', path: '/auth/sessions/:id', params: IdParams, response: null },
  changePassword: { method: 'POST', path: '/auth/password', body: PasswordChange, response: null },
});
