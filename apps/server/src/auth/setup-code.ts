// Who may set the first password (S5). Until it is set, whoever reaches the server could claim it,
// so a browser anywhere but on the server's own computer must type a code that only the server's
// log shows: reading that log is what its owner can do and a stranger on the network cannot.
import { randomInt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import type { Logger } from '../contracts/logger.ts';
import { bareAddress } from '../http/address.ts';
import { type ProxyTrust, trustedHops } from '../http/security.ts';

/** Crockford's base 32: no I, L, O or U, so a code read off a screen is typed right. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUPS = 3;
const GROUP_LENGTH = 4;

/** What a person may type for a character that is not in the alphabet. */
const LOOKALIKES: Readonly<Record<string, string>> = { I: '1', L: '1', O: '0' };

function newCode(): string {
  const group = () =>
    Array.from({ length: GROUP_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return Array.from({ length: GROUPS }, group).join('-');
}

/** `typed` as the code it means: case, spaces, hyphens and lookalikes do not matter. */
function normalized(typed: string): Buffer {
  const text = typed
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[ILO]/g, (character) => LOOKALIKES[character] ?? character);
  return Buffer.from(text, 'utf8');
}

/** The code of one first run: 60 random bits, kept in memory only and written to the log once. */
export class SetupCode {
  readonly #logger: Logger;
  #code: string | undefined;

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  /** Makes the code and writes it to the log, unless that is done. */
  announce(): string {
    if (this.#code === undefined) {
      this.#code = newCode();
      this.#logger.warn(
        `No password is set yet. Open the app on this computer to set it, or from another device with this setup code: ${this.#code}`,
      );
    }
    return this.#code;
  }

  /** Whether `typed` is the code. */
  accepts(typed: string | undefined): boolean {
    const expected = normalized(this.announce());
    const given = normalized(typed ?? '');
    return given.byteLength === expected.byteLength && timingSafeEqual(given, expected);
  }

  /** The password is set: the code ends, and a later first run (a password reset) gets its own. */
  end(): void {
    this.#code = undefined;
  }
}

function isLoopbackAddress(address: string): boolean {
  const bare = bareAddress(address);
  return bare === '::1' || (isIP(bare) === 4 && bare.startsWith('127.'));
}

function isLoopbackHost(host: string | undefined): boolean {
  if (host === undefined || !URL.canParse(`http://${host}`)) return false;
  const { hostname } = new URL(`http://${host}`);
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  return isLoopbackAddress(hostname.replace(/^\[|\]$/g, ''));
}

/**
 * Whether `request` comes from a browser on the server's own computer, which needs no code. The
 * connection must be a local one and nothing may say it was passed on: no proxy is configured, no
 * forwarding header is there, and the browser asked for this computer by name. Without that last
 * check a web page could point its own name here (DNS rebinding) and claim the server itself. In a
 * container every connection comes from Docker's network, so the code is always asked for there.
 */
export function isOnTheServer(request: FastifyRequest, trustProxy: ProxyTrust): boolean {
  const { headers } = request;
  return (
    trustedHops(trustProxy) === 0 &&
    headers.forwarded === undefined &&
    headers['x-forwarded-for'] === undefined &&
    headers['x-real-ip'] === undefined &&
    isLoopbackAddress(request.raw.socket.remoteAddress ?? '') &&
    isLoopbackHost(headers.host)
  );
}
