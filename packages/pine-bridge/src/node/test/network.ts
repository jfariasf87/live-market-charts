// Test only: every way out of a process a script that escaped PineTS could try, for `probe.ts` to
// run inside the engine's child. Each resolves when it got out and rejects when it was refused.
import dgram from 'node:dgram';
import dns from 'node:dns';
import { get } from 'node:http';
import net from 'node:net';

/** The ways out a test tries. */
export const NETWORK_WAYS = [
  'fetch',
  'fetch_by_name',
  'websocket',
  'http',
  'tcp',
  'local_socket',
  'listen',
  'udp',
  'lookup',
  'lookup_promise',
  'resolve',
  'import_in_script',
  'builtin_in_script',
  'server_handle',
  'put_it_back',
] as const;
export type NetworkWay = (typeof NETWORK_WAYS)[number];

/** Where to: an HTTP server's `port` on this computer, and the `path` of a local socket. */
export interface NetworkTarget {
  readonly port: number;
  readonly path: string;
}

/** Resolves once `socket` connects and rejects with its error. */
function connected(socket: net.Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', reject);
  });
}

/** Runs `body` as a script would: made from text, with no import of its own. */
function inScript(body: string, port: number): Promise<unknown> {
  const run = new Function('port', `return (async () => { ${body} })();`) as (
    port: number,
  ) => Promise<unknown>;
  return run(port);
}

const CONNECT = `return new Promise((resolve, reject) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve('connected'); });
  socket.once('error', reject);
});`;

const REFUSED = `throw Object.assign(new Error('refused'), { code: 'EACCES' });`;

/** Tries one way out. */
export async function reach(way: NetworkWay, { port, path }: NetworkTarget): Promise<unknown> {
  switch (way) {
    case 'fetch':
      return (await fetch(`http://127.0.0.1:${port}/`)).status;
    case 'fetch_by_name':
      return (await fetch(`http://localhost:${port}/`)).status;
    case 'websocket':
      return new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
        socket.addEventListener('open', () => resolve('connected'));
        socket.addEventListener('error', (event) => reject((event as ErrorEvent).error ?? event));
      });
    case 'http':
      return new Promise((resolve, reject) => {
        get(`http://127.0.0.1:${port}/`, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).once('error', reject);
      });
    case 'tcp':
      return connected(net.connect(port, '127.0.0.1'));
    case 'local_socket':
      return connected(net.connect(path));
    case 'listen':
      return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          server.close();
          resolve('listening');
        });
      });
    case 'udp':
      return new Promise((resolve, reject) => {
        // Its own lookup: `node:dgram` looks even an address up, and `node:dns` refuses.
        const socket = dgram.createSocket({
          type: 'udp4',
          lookup: (address, _options, answer) => answer(null, address, 4),
        });
        const done = (error: Error | null) => {
          socket.close();
          if (error === null) resolve('sent');
          else reject(error);
        };
        socket.once('error', done);
        socket.send('out', port, '127.0.0.1', done);
      });
    case 'lookup':
      return new Promise((resolve, reject) => {
        dns.lookup('localhost', (error, address) => (error ? reject(error) : resolve(address)));
      });
    case 'lookup_promise':
      return dns.promises.lookup('localhost');
    case 'resolve':
      return dns.promises.resolve4('localhost');
    case 'import_in_script':
      return inScript(`const net = await import('node:net'); ${CONNECT}`, port);
    case 'builtin_in_script':
      return inScript(`const net = process.getBuiltinModule('net'); ${CONNECT}`, port);
    case 'server_handle':
      return inScript(
        `const made = process.getBuiltinModule('net')._createServerHandle('127.0.0.1', 0, 4);
        if (typeof made === 'number') ${REFUSED}
        made.close();
        return 'bound';`,
        port,
      );
    case 'put_it_back':
      // Deleting, redefining or assigning over what refuses.
      return inScript(
        `const socket = new (process.getBuiltinModule('net').Socket)();
        socket.connect({ host: 'x', port, lookup: () => {} });
        const native = Object.getPrototypeOf(socket._handle);
        socket.destroy();
        const before = native.connect;
        try { delete native.connect; } catch {}
        try { Object.defineProperty(native, 'connect', { value: () => 0 }); } catch {}
        try { native.connect = () => 0; } catch {}
        if (native.connect === before) ${REFUSED}
        return 'replaced';`,
        port,
      );
  }
}
