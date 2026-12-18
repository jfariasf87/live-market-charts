// Web Push HTTP transport: encrypts the payload (RFC 8291) and signs VAPID headers (RFC 8292)
// through `web-push`, then sends the request to a public address only (every browser's push service
// has one), with an injected clock and sender so timeouts and local test receivers are
// deterministic.
import type { PushSubscriptionJson } from '@md/protocol/push';
import { generateRequestDetails } from 'web-push';
import type { Clock } from '../contracts/clock.ts';
import { createOutboundSend, type HttpSend, PrivateAddressError } from '../outbound/index.ts';

/** How long a single Web Push HTTP request may take before aborting. */
export const PUSH_TIMEOUT_MS = 10_000;

/** Default RFC 8292 VAPID subject when the operator configures none. */
export const DEFAULT_VAPID_SUBJECT = 'mailto:alerts@live-market-charts.local';

/** How long a push service should retain an undelivered notification (24 hours). */
export const PUSH_TTL_SECONDS = 86_400;

export interface PushSendRequest {
  readonly subscription: PushSubscriptionJson;
  readonly payload: string;
  readonly vapid: {
    readonly subject: string;
    readonly publicKey: string;
    readonly privateKey: string;
  };
  readonly timeoutMs: number;
}

/** Result of sending one encrypted Web Push request to a push service. */
export type PushTransportResult =
  | { readonly ok: true; readonly statusCode: number }
  | { readonly ok: false; readonly kind: 'expired'; readonly statusCode: 404 | 410 }
  | {
      readonly ok: false;
      readonly kind: 'http_failure';
      readonly statusCode: number;
      readonly message: string;
    }
  | { readonly ok: false; readonly kind: 'timeout'; readonly message: string }
  | { readonly ok: false; readonly kind: 'network_failure'; readonly message: string };

/** Network seam for Web Push delivery. */
export interface PushTransport {
  send(request: PushSendRequest): Promise<PushTransportResult>;
}

export interface WebPushTransportOptions {
  readonly clock: Clock;
  /** How a request leaves the server; by default only to public addresses. */
  readonly send?: HttpSend;
}

/**
 * Production Web Push transport: uses `web-push.generateRequestDetails` for RFC 8291 encryption
 * and RFC 8292 VAPID JWT signing, and delivers with a `clock.after` timeout.
 */
export function createWebPushTransport(options: WebPushTransportOptions): PushTransport {
  const send = options.send ?? createOutboundSend();

  return {
    async send(request: PushSendRequest): Promise<PushTransportResult> {
      let details: ReturnType<typeof generateRequestDetails>;
      try {
        details = generateRequestDetails(
          {
            endpoint: request.subscription.endpoint,
            keys: request.subscription.keys,
            ...(request.subscription.expirationTime === undefined
              ? {}
              : { expirationTime: request.subscription.expirationTime }),
          },
          request.payload,
          {
            vapidDetails: request.vapid,
            TTL: PUSH_TTL_SECONDS,
            contentEncoding: 'aes128gcm',
          },
        );
      } catch (error) {
        return {
          ok: false,
          kind: 'network_failure',
          message:
            error instanceof Error ? error.message : 'Could not prepare the push notification.',
        };
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = options.clock.after(request.timeoutMs, () => {
        timedOut = true;
        controller.abort();
      });

      const headers = new Headers();
      for (const [name, value] of Object.entries(details.headers)) {
        headers.set(name, String(value));
      }

      try {
        const body = details.body === null ? undefined : new Uint8Array(details.body);
        const response = await send(details.endpoint, {
          method: details.method,
          headers,
          ...(body === undefined ? {} : { body }),
          redirect: 'manual',
          signal: controller.signal,
        });
        const statusCode = response.status;
        if (statusCode >= 200 && statusCode < 300) {
          return { ok: true, statusCode };
        }
        if (statusCode === 404 || statusCode === 410) {
          return { ok: false, kind: 'expired', statusCode };
        }
        return {
          ok: false,
          kind: 'http_failure',
          statusCode,
          message: `The push service answered HTTP ${statusCode}.`,
        };
      } catch (error) {
        if (error instanceof PrivateAddressError) {
          return {
            ok: false,
            kind: 'network_failure',
            message: 'The push service’s address is on a private network.',
          };
        }
        if (timedOut) {
          return {
            ok: false,
            kind: 'timeout',
            message: 'The push service did not answer in time.',
          };
        }
        return {
          ok: false,
          kind: 'network_failure',
          message: 'Could not reach the push service.',
        };
      } finally {
        timer.cancel();
      }
    },
  };
}
