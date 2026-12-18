// Local HTTP webhook receiver for e2e tests (Q-01, Q-02).
// Listens on an ephemeral localhost port, records every incoming webhook request, and lets tests
// await a matching delivery without polling sleeps.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedWebhook {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly json: unknown;
  readonly receivedAt: number;
}

export interface WebhookReceiver {
  /** Base URL of the local receiver (for example `http://127.0.0.1:54321/hook`). */
  readonly url: string;
  /** Every request received so far, in arrival order. */
  readonly requests: readonly ReceivedWebhook[];
  /** Resolves with the first received request matching `predicate` (or any request when omitted). */
  waitForRequest(
    predicate?: (request: ReceivedWebhook) => boolean,
    timeoutMs?: number,
  ): Promise<ReceivedWebhook>;
  /** Clears recorded requests. */
  clear(): void;
  /** Closes the HTTP server cleanly. */
  close(): Promise<void>;
}

/** Starts an ephemeral localhost HTTP server that records every request it receives. */
export async function startWebhookReceiver(statusCode = 200): Promise<WebhookReceiver> {
  const requests: ReceivedWebhook[] = [];
  const waiters: Array<{
    readonly predicate: (request: ReceivedWebhook) => boolean;
    readonly resolve: (request: ReceivedWebhook) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let json: unknown;
      try {
        json = body.length > 0 ? JSON.parse(body) : undefined;
      } catch {
        json = undefined;
      }
      const entry: ReceivedWebhook = {
        method: req.method ?? 'POST',
        path: req.url ?? '/',
        headers: req.headers,
        body,
        json,
        receivedAt: Date.now(),
      };
      requests.push(entry);

      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const waiter = waiters[index];
        if (waiter?.predicate(entry)) {
          clearTimeout(waiter.timer);
          waiters.splice(index, 1);
          waiter.resolve(entry);
        }
      }

      res.statusCode = statusCode;
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}/hook`;

  return {
    url,
    get requests() {
      return requests;
    },
    waitForRequest(
      predicate: (request: ReceivedWebhook) => boolean = () => true,
      timeoutMs = 15_000,
    ): Promise<ReceivedWebhook> {
      const existing = requests.find(predicate);
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise<ReceivedWebhook>((resolveWait, rejectWait) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((item) => item.resolve === resolveWait);
          if (idx !== -1) waiters.splice(idx, 1);
          rejectWait(
            new Error(
              `Timed out after ${timeoutMs} ms waiting for webhook delivery (${requests.length} received).`,
            ),
          );
        }, timeoutMs);
        waiters.push({ predicate, resolve: resolveWait, timer });
      });
    },
    clear() {
      requests.length = 0;
    },
    close(): Promise<void> {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
      }
      return new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}
