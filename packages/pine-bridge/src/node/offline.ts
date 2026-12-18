// No network in the engine's child (S2). Node 24's permission model has no network permission, so
// this module takes the network away itself, and `child.ts` imports it before anything else, the
// engine included. Every way out of the process (`fetch`, `WebSocket`, `node:http`, `node:tls`,
// `node:net`, `node:dgram`, `node:dns`) ends in a method of one of four native classes or in
// `dns.lookup`. Those methods are replaced, for good, by ones that answer "permission denied", and
// `--permission` keeps the native bindings themselves (`process.binding`) out of a script's reach.
// The channel to the server is open before this runs and needs none of them.
import dgram from 'node:dgram';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { getSystemErrorMap } from 'node:util';

/**
 * A native method's answer when the system refuses, which `node:net` turns into an `EACCES` error.
 * The number is libuv's, and differs between systems.
 */
const REFUSED = [...getSystemErrorMap()].find(([, [name]]) => name === 'EACCES')?.[0] ?? -1;

/** The methods that open, bind or use a connection, by native class. */
const STREAM_METHODS = ['connect', 'connect6', 'bind', 'bind6', 'listen'] as const;
const DATAGRAM_METHODS = [
  'connect',
  'connect6',
  'bind',
  'bind6',
  'send',
  'send6',
  'sendmsg',
] as const;

/** A socket's native handle: a hidden property of `net.Socket`. */
interface WithHandle {
  readonly _handle?: object | null;
}

function replace(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, writable: false, configurable: false });
}

function refuseMethods(handle: object | null | undefined, names: readonly string[]): void {
  // Fails closed: a Node whose internals moved stops the child rather than leave it connected.
  if (handle === null || handle === undefined) {
    throw new Error('The Pine engine could not turn its network off, so it does not start.');
  }
  const native = Object.getPrototypeOf(handle) as object;
  for (const name of names) {
    if (name in native) replace(native, name, () => REFUSED);
  }
}

/** The native handle a `net.Socket` makes for `target`. Nothing is sent: it is closed at once. */
function streamHandle(target: net.NetConnectOpts): object | null | undefined {
  const socket = new net.Socket();
  socket.on('error', () => {});
  socket.connect(target);
  const handle = (socket as WithHandle)._handle;
  socket.destroy();
  return handle;
}

/** The native handle of a UDP socket, which `node:dgram` keeps under a symbol. */
function datagramHandle(): object | undefined {
  const socket = dgram.createSocket('udp4');
  const handle = Object.getOwnPropertySymbols(socket)
    .map((key) => (socket as unknown as Record<symbol, unknown>)[key])
    .map((state) => (state as { readonly handle?: object } | null | undefined)?.handle)
    .find((found) => typeof found === 'object');
  socket.close();
  return handle;
}

function refused(): NodeJS.ErrnoException {
  return Object.assign(new Error('The Pine engine has no network.'), { code: 'EACCES' });
}

/** Refuses a callback-style lookup as `node:dns` does: through its last argument. */
function refuseCallback(...args: readonly unknown[]): void {
  const callback = args.at(-1);
  if (typeof callback !== 'function') throw refused();
  process.nextTick(() => callback(refused()));
}

/** Takes the network away from this process. There is no way back. */
function goOffline(): void {
  // A TCP handle exists as soon as a name is to be looked up; this lookup never answers.
  const tcp = streamHandle({ host: 'offline.invalid', port: 1, lookup: () => {} });
  // A Unix socket or a Windows pipe reaches local services (Docker's, say) as TCP would.
  const pipe = streamHandle({
    path: process.platform === 'win32' ? '\\\\.\\pipe\\md-offline' : '/md-offline',
  });
  refuseMethods(tcp, STREAM_METHODS);
  refuseMethods(pipe, STREAM_METHODS);
  refuseMethods(datagramHandle(), DATAGRAM_METHODS);

  const resolver = (new dns.Resolver() as WithHandle)._handle;
  const queries = Object.getOwnPropertyNames(Object.getPrototypeOf(resolver ?? {}));
  refuseMethods(
    resolver,
    queries.filter((name) => name.startsWith('query') || name === 'getHostByAddr'),
  );
  for (const name of ['lookup', 'lookupService'] as const) {
    replace(dns, name, refuseCallback);
    replace(dns.promises, name, () => Promise.reject(refused()));
  }
  syncBuiltinESMExports();
}

goOffline();
