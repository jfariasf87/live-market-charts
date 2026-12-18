// Webhook HTTP transport: sends one request with a 10 s timeout, to a public address or one the
// operator allows, and follows no redirect, so it never goes anywhere the policy did not inspect.
import type { WebhookContentType } from '@md/core/webhook/request';
import type { WebhookHeader, WebhookMethod } from '@md/protocol/webhook';
import type { Clock } from '../contracts/clock.ts';
import { createOutboundSend, type HttpSend, PrivateAddressError } from '../outbound/index.ts';

/** How long a single webhook HTTP attempt may take before it is aborted. */
export const WEBHOOK_TIMEOUT_MS = 10_000;

/** A complete HTTP request ready for the wire. Carries the secret — never log or store. */
export interface WebhookTransportRequest {
  readonly method: WebhookMethod;
  readonly url: string;
  /** Custom headers only; `Content-Type` is always appended last by the transport. */
  readonly headers: readonly WebhookHeader[];
  readonly body: string;
  readonly contentType: WebhookContentType;
  readonly timeoutMs: number;
}

/** The transport outcome of one HTTP attempt, discriminated by `kind`. */
export type WebhookTransportResponse =
  | { readonly kind: 'response'; readonly statusCode: number }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'network_failure' }
  | { readonly kind: 'private_address' };

/** Network seam for webhook delivery; tests substitute an in-process receiver or fake. */
export interface WebhookTransport {
  send(request: WebhookTransportRequest): Promise<WebhookTransportResponse>;
}

export interface HttpWebhookTransportOptions {
  readonly clock: Clock;
  /** How a request leaves the server; by default only to public addresses. */
  readonly send?: HttpSend;
}

/**
 * Builds the production `WebhookTransport` over `createOutboundSend`:
 * - `redirect: 'manual'` so 3xx answers surface as `http_failure` without following `Location`;
 * - `clock.after(timeoutMs)` aborts the request deterministically (works with `ManualClock`);
 * - custom headers are applied first and `Content-Type` is always set last.
 */
export function createHttpWebhookTransport(options: HttpWebhookTransportOptions): WebhookTransport {
  const send = options.send ?? createOutboundSend();

  return {
    async send(request: WebhookTransportRequest): Promise<WebhookTransportResponse> {
      const controller = new AbortController();
      let timedOut = false;
      const timer = options.clock.after(request.timeoutMs, () => {
        timedOut = true;
        controller.abort();
      });

      const headers = new Headers();
      for (const header of request.headers) {
        headers.append(header.name, header.value);
      }
      // Content-Type is set last so the body's type is always ours to decide.
      headers.set('Content-Type', request.contentType);

      try {
        const response = await send(request.url, {
          method: request.method,
          headers,
          body: request.body,
          redirect: 'manual',
          signal: controller.signal,
        });
        return { kind: 'response', statusCode: response.status };
      } catch (error) {
        if (error instanceof PrivateAddressError) return { kind: 'private_address' };
        return timedOut ? { kind: 'timeout' } : { kind: 'network_failure' };
      } finally {
        timer.cancel();
      }
    },
  };
}
