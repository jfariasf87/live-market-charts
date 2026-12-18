// One HTTP request to an address someone gave the server (S3). Every address the host's name stands
// for is checked as the connection is made, on the answer the connection then uses: a check before
// it could be answered with a public address and the connection with a private one (DNS rebinding).
// `fetch` has no place for that check, so this is `node:http`. Redirects are never followed.
import { lookup as systemLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { createAddressFilter } from './address.ts';

/** What a transport needs of `fetch`: the request as it is, and the answer's status alone. */
export type HttpSend = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Headers;
    readonly body?: string | Uint8Array<ArrayBuffer>;
    readonly redirect: 'manual';
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly status: number }>;

/** The request would have gone to an address that is not public and not allowed. */
export class PrivateAddressError extends Error {
  readonly kind = 'private_address';

  constructor() {
    super('The address is on a private network.');
  }
}

export interface OutboundOptions {
  /** Addresses and networks (`192.168.1.0/24`) allowed although they are not public. */
  readonly allowed?: readonly string[];
  /** Looks a name up; tests answer without a network. */
  readonly lookup?: typeof systemLookup;
}

/** What `fetch` sends unasked, which some receivers refuse a request without. */
const DEFAULT_HEADERS = { accept: '*/*', 'user-agent': 'node' } as const;

/** Looks names up as Node does, and refuses a name when any of its addresses is refused. */
function checkedLookup(
  lookup: typeof systemLookup,
  mayReach: (address: string) => boolean,
): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      const [first] = addresses ?? [];
      if (error !== null) callback(error, '');
      else if (first === undefined || !addresses.every(({ address }) => mayReach(address))) {
        callback(new PrivateAddressError(), '');
      } else if (options.all === true) callback(null, addresses);
      else callback(null, first.address, first.family);
    });
  };
}

/** Builds the sender of the server's webhooks and push messages. */
export function createOutboundSend(options: OutboundOptions = {}): HttpSend {
  const mayReach = createAddressFilter(options.allowed ?? []);
  const lookup = checkedLookup(options.lookup ?? systemLookup, mayReach);

  return (address, { method, headers, body, signal }) =>
    new Promise((resolve, reject) => {
      const url = new URL(address);
      // An address in the URL is connected to without a lookup. `URL` has already written it out
      // (`2130706433` and `0x7f.1` are `127.0.0.1`).
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      if (isIP(literal) !== 0 && !mayReach(literal)) {
        reject(new PrivateAddressError());
        return;
      }
      const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
        url,
        // No agent: a connection is made, and checked, for this request alone.
        {
          method,
          headers: { ...DEFAULT_HEADERS, ...Object.fromEntries(headers) },
          signal,
          lookup,
          agent: false,
        },
        (response) => {
          resolve({ status: response.statusCode ?? 0 });
          // The status is all that is asked for; the rest of the answer is not read.
          response.destroy();
        },
      );
      request.once('error', reject);
      // Dropping the answer can fail the request a second time; it has been answered.
      request.on('error', () => {});
      request.end(body);
    });
}
