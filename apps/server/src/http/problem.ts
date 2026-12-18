// RFC 9457 Problem JSON construction, error mapping, and Fastify error handling.
import {
  ERROR_STATUS,
  ERROR_TITLES,
  type ErrorCode,
  type Problem,
  type ProblemIssue,
  problemType,
} from '@md/protocol/errors';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import type { Logger } from '../contracts/logger.ts';
import type { Refusal } from '../contracts/store.ts';
import type { Redactor } from '../secrets/index.ts';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/**
 * Origin check refusal (403). Uses RFC 9457 Problem shape with `origin_mismatch`;
 * protocol `ERROR_CODES` does not yet define a 403 code.
 */
export interface OriginMismatchProblem {
  readonly type: '/problems/origin_mismatch';
  readonly title: string;
  readonly status: 403;
  readonly code: 'origin_mismatch';
  readonly detail: string;
  readonly instance?: string;
}

export type ProblemPayload = Problem | OriginMismatchProblem;

export interface ProblemOptions {
  readonly detail?: string;
  readonly instance?: string;
  readonly issues?: readonly ProblemIssue[];
  readonly retryAfterMs?: number;
  readonly revision?: number;
}

/** Builds a protocol `Problem` whose `type`, `title` and `status` match `code`. */
export function createProblem(code: ErrorCode, options?: ProblemOptions): Problem {
  const base: Problem = {
    type: problemType(code),
    title: ERROR_TITLES[code],
    status: ERROR_STATUS[code],
    code,
    ...(options?.detail === undefined ? {} : { detail: options.detail }),
    ...(options?.instance === undefined ? {} : { instance: options.instance }),
    ...(options?.issues === undefined ? {} : { issues: [...options.issues] }),
    ...(options?.retryAfterMs === undefined ? {} : { retryAfterMs: options.retryAfterMs }),
    ...(options?.revision === undefined ? {} : { revision: options.revision }),
  };
  return base;
}

/** Builds a 403 `origin_mismatch` RFC 9457 problem response. */
export function createOriginMismatchProblem(instance?: string): OriginMismatchProblem {
  return {
    type: '/problems/origin_mismatch',
    title: 'Origin not allowed',
    status: 403,
    code: 'origin_mismatch',
    detail: 'The request origin does not match this server.',
    ...(instance === undefined ? {} : { instance }),
  };
}

/** Thrown by route handlers or hooks to answer with a structured Problem response. */
export class HttpProblemError extends Error {
  readonly kind = 'http_problem' as const;
  readonly status: number;
  readonly problem: ProblemPayload;

  constructor(problem: ProblemPayload) {
    super(problem.detail ?? problem.title);
    this.name = 'HttpProblemError';
    this.status = problem.status;
    this.problem = problem;
  }
}

/** Creates an `HttpProblemError` for a protocol `ErrorCode`. */
export function httpProblem(code: ErrorCode, options?: ProblemOptions): HttpProblemError {
  return new HttpProblemError(createProblem(code, options));
}

/** Maps a repository `Refusal` to the matching `HttpProblemError`. */
export function problemFromRefusal(refusal: Refusal, instance?: string): HttpProblemError {
  switch (refusal.code) {
    case 'not_found':
      return httpProblem('not_found', { instance });
    case 'revision_conflict':
      return httpProblem('revision_conflict', { revision: refusal.revision, instance });
    case 'storage_unavailable':
      return httpProblem('storage_unavailable', { instance });
  }
}

/** Sends a `ProblemPayload` with `application/problem+json` and optional `Retry-After`. */
export function sendProblem(reply: FastifyReply, payload: ProblemPayload): FastifyReply {
  if ('retryAfterMs' in payload && payload.retryAfterMs !== undefined) {
    const seconds =
      payload.retryAfterMs === 0 ? 0 : Math.max(1, Math.ceil(payload.retryAfterMs / 1000));
    reply.header('retry-after', String(seconds));
  }
  return reply.code(payload.status).type(PROBLEM_CONTENT_TYPE).send(payload);
}

/** Extracts just the URL pathname (stripping query strings that could carry sensitive data). */
export function requestPathname(url: string): string {
  const queryStart = url.indexOf('?');
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

function mapValidationLocation(context: string | undefined): ProblemIssue['in'] {
  if (context === 'params') return 'params';
  if (context === 'querystring') return 'query';
  return 'body';
}

function parseInstancePath(instancePath: string): (string | number)[] {
  if (instancePath.length === 0 || instancePath === '/') return [];
  return instancePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .slice(0, 32)
    .map((segment) => (/^(?:0|[1-9]\d*)$/.test(segment) ? Number(segment) : segment));
}

function isFastifyError(error: unknown): error is FastifyError {
  return error instanceof Error;
}

const BAD_REQUEST_CODES = new Set([
  'FST_ERR_CTP_INVALID_JSON_BODY',
  'FST_ERR_CTP_EMPTY_JSON_BODY',
  'FST_ERR_CTP_INVALID_CONTENT_LENGTH',
  'FST_ERR_CTP_INVALID_MEDIA_TYPE',
  'FST_ERR_CTP_BODY_TOO_LARGE',
]);

/**
 * Converts any Fastify or handler error into a safe RFC 9457 Problem response.
 * Internal errors never expose stack traces or error details beyond the request id.
 */
export function mapFastifyError(
  error: unknown,
  request: FastifyRequest,
  logger: Logger,
  redact?: Redactor,
): ProblemPayload {
  const instance = requestPathname(request.url);

  if (error instanceof HttpProblemError) {
    return error.problem;
  }

  if (hasZodFastifySchemaValidationErrors(error)) {
    const location = mapValidationLocation(error.validationContext);
    const issues: ProblemIssue[] = error.validation.slice(0, 100).map((item) => ({
      in: location,
      path: parseInstancePath(item.instancePath),
      message: (item.message && item.message.length > 0 ? item.message : 'Invalid value.').slice(
        0,
        500,
      ),
    }));
    return createProblem('invalid_request', {
      instance,
      issues:
        issues.length > 0 ? issues : [{ in: location, path: [], message: 'Invalid request.' }],
    });
  }

  if (isFastifyError(error)) {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || error.statusCode === 413) {
      return createProblem('payload_too_large', { instance });
    }
    if (error.code === 'FST_STATIC_FORBIDDEN_PATH') {
      return createProblem('invalid_request', {
        instance,
        detail: 'The requested path is not valid.',
      });
    }
    if (
      (error.code !== undefined && BAD_REQUEST_CODES.has(error.code)) ||
      error.statusCode === 400
    ) {
      return createProblem('invalid_request', {
        instance,
        detail: 'The request could not be parsed.',
      });
    }
  }

  const rawMessage = error instanceof Error ? error.message : String(error);
  const safeMessage = redact === undefined ? rawMessage : redact(rawMessage);
  logger.error(
    {
      reqId: request.id,
      method: request.method,
      path: instance,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: safeMessage,
    },
    'Unhandled request error',
  );

  return createProblem('internal_error', {
    instance,
    detail: `Request id: ${request.id}`,
  });
}
