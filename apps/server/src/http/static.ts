// Static web-app serving: immutable hashed assets, precompressed .br/.gz,
// SPA index.html fallback with no-cache, strict path-traversal rejection, and the Pine worker's
// own content security policy.
import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createProblem, requestPathname, sendProblem } from './problem.ts';

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const NO_CACHE_CONTROL = 'no-cache';

/**
 * The Pine worker's policy (docs/pine-ts.md §4.k). A dedicated worker takes its policy from its
 * script's response, not from the page's. PineTS compiles a script with `new Function`, so the
 * worker allows eval; its data reaches it through the page, so it may connect nowhere.
 */
export const PINE_WORKER_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'";

/** Vite's name for the Pine worker's chunk (`new Worker(new URL('./pine.worker.ts', …))`). */
const PINE_WORKER_CHUNK = /^assets\/pine\.worker-[\w-]+\.js$/;

const DOT_DOT_SEGMENT = /(?:^|\/)\.\.(?:\/|$)/;
const ENCODED_SLASH_OR_BACKSLASH = /%5c/i;
const ENCODED_NULL = /%00/;
const ENCODED_DOT_DOT = /%2e%2e/i;

/**
 * Checks whether a raw request URL pathname is free of traversal segments, backslashes, null
 * bytes, and malformed percent-encodings (including encoded and double-encoded `..`).
 */
export function isSafeStaticPath(rawUrl: string): boolean {
  const rawPath = requestPathname(rawUrl);
  if (
    rawPath.includes('\0') ||
    rawPath.includes('\\') ||
    ENCODED_NULL.test(rawPath) ||
    ENCODED_SLASH_OR_BACKSLASH.test(rawPath) ||
    DOT_DOT_SEGMENT.test(rawPath)
  ) {
    return false;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }

  if (
    decoded.includes('\0') ||
    decoded.includes('\\') ||
    DOT_DOT_SEGMENT.test(decoded) ||
    ENCODED_DOT_DOT.test(decoded) ||
    ENCODED_SLASH_OR_BACKSLASH.test(decoded) ||
    ENCODED_NULL.test(decoded)
  ) {
    return false;
  }

  return true;
}

function logicalAssetPath(webRoot: string, servedFilePath: string): string {
  const rel = relative(webRoot, servedFilePath).split(sep).join('/');
  if (rel.endsWith('.br')) return rel.slice(0, -3);
  if (rel.endsWith('.gz')) return rel.slice(0, -3);
  if (rel.endsWith('.deflate')) return rel.slice(0, -8);
  return rel;
}

/** Registers static asset serving and the non-`/api` SPA fallback onto `app`. */
export async function registerStaticFiles(app: FastifyInstance, webRoot: string): Promise<void> {
  const resolvedRoot = resolve(webRoot);
  const pineWorkerReplies = new WeakSet<FastifyReply>();

  // Every response gets the page's policy in the app's `onSend` hook (`applySecurityHeaders`),
  // after `setHeaders` has run. This hook is added after that one, and before the static routes
  // exist so that they inherit it: it runs last and puts the worker's policy back.
  app.addHook('onSend', async (_request, reply, payload) => {
    if (pineWorkerReplies.has(reply)) reply.header('content-security-policy', PINE_WORKER_CSP);
    return payload;
  });

  await app.register(fastifyStatic, {
    root: resolvedRoot,
    prefix: '/',
    wildcard: true,
    preCompressed: true,
    dotfiles: 'ignore',
    index: ['index.html'],
    cacheControl: false,
    suppressWarning: true,
    allowedPath: (pathName) => pathName !== '/api' && !pathName.startsWith('/api/'),
    setHeaders: (reply, filePath) => {
      const logical = logicalAssetPath(resolvedRoot, filePath);
      if (logical.startsWith('assets/')) {
        reply.header('cache-control', IMMUTABLE_CACHE_CONTROL);
      } else {
        reply.header('cache-control', NO_CACHE_CONTROL);
      }
      if (PINE_WORKER_CHUNK.test(logical)) {
        pineWorkerReplies.add(reply);
      }
    },
  });

  app.setNotFoundHandler((request, reply) => {
    const pathname = requestPathname(request.url);
    const rawUrl = request.raw.url ?? request.url;

    if (!isSafeStaticPath(rawUrl)) {
      return sendProblem(
        reply,
        createProblem('invalid_request', {
          instance: pathname,
          detail: 'The requested path is not valid.',
        }),
      );
    }

    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    if (isApi || !isRead) {
      return sendProblem(reply, createProblem('not_found', { instance: pathname }));
    }

    if (!existsSync(join(resolvedRoot, 'index.html'))) {
      return sendProblem(reply, createProblem('not_found', { instance: pathname }));
    }

    reply.header('cache-control', NO_CACHE_CONTROL);
    return reply.sendFile('index.html', resolvedRoot);
  });
}
