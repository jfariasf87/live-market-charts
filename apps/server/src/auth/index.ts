// Authentication: scrypt password hashing, hashed-token sessions, login rate limiting and routes.
export {
  hashPassword,
  PASSWORD_HASH_VERSION,
  SCRYPT_PARAMS,
  verifyPassword,
} from './password.ts';
export {
  LOGIN_MAX_FAILURES,
  LOGIN_MAX_FAILURES_OVERALL,
  LOGIN_WINDOW_MS,
  LoginRateLimiter,
  type RateLimitCheck,
} from './rate-limit.ts';
export { authRoutes } from './routes.ts';
export {
  type AuthenticateDeps,
  authenticateRequest,
  clearSessionCookie,
  generateSessionToken,
  hashSessionToken,
  SESSION_REFRESH_THRESHOLD_MS,
  SESSION_TOKEN_BYTES,
  SESSION_TTL_MS,
  type SessionTokenPair,
  setSessionCookie,
  toProtocolSession,
} from './session.ts';
