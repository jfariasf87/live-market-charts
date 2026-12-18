// The sender against a receiver on this computer: private addresses refused however they are
// written or looked up, before anything is sent, and the request as `fetch` made it. No test
// leaves the computer: the lookups are answered here.
import type { lookup as systemLookup } from 'node:dns';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { type AddressInfo, getDefaultAutoSelectFamily, setDefaultAutoSelectFamily } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createOutboundSend, type HttpSend, PrivateAddressError } from './send.ts';

interface Received {
  readonly method: string | undefined;
  readonly path: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A receiver on 127.0.0.1 that answers with `status`, or never without one. */
async function receiver(status?: number, location = 'http://127.0.0.1/elsewhere') {
  const received: Received[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    received.push({ method: request.method, path: request.url, headers: request.headers, body });
    if (status !== undefined) response.writeHead(status, { location }).end('a body nobody reads');
  });
  let connections = 0;
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  });
  const { port } = server.address() as AddressInfo;
  return { port, received, connections: () => connections };
}

/** A name service that answers every name with `addresses`. */
function answers(...addresses: string[]): typeof systemLookup {
  const lookup = (
    _name: string,
    _options: object,
    done: (error: null, found: { address: string; family: number }[]) => void,
  ) =>
    done(
      null,
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
  return lookup as unknown as typeof systemLookup;
}

function post(send: HttpSend, url: string, signal = new AbortController().signal) {
  const headers = new Headers({ 'Content-Type': 'text/plain', 'X-Kind': 'alert' });
  return send(url, { method: 'POST', headers, body: 'héllo', redirect: 'manual', signal });
}

describe('the outbound sender', () => {
  it('sends the request and answers with the status', async () => {
    const { port, received } = await receiver(204);
    const send = createOutboundSend({ allowed: ['127.0.0.1'] });
    expect(await post(send, `http://127.0.0.1:${port}/hook?a=1`)).toEqual({ status: 204 });
    expect(received).toEqual([
      {
        method: 'POST',
        path: '/hook?a=1',
        body: 'héllo',
        headers: {
          host: `127.0.0.1:${port}`,
          connection: 'close',
          accept: '*/*',
          'user-agent': 'node',
          'content-type': 'text/plain',
          'content-length': '6',
          'x-kind': 'alert',
        },
      },
    ]);
  });

  it('sends bytes as they are, and the caller’s own headers over the usual ones', async () => {
    const { port, received } = await receiver(201);
    const send = createOutboundSend({ allowed: ['127.0.0.1'] });
    await send(`http://127.0.0.1:${port}/`, {
      method: 'PUT',
      headers: new Headers({ 'User-Agent': 'mine' }),
      body: new Uint8Array([65, 66]),
      redirect: 'manual',
      signal: new AbortController().signal,
    });
    expect(received[0]).toMatchObject({ method: 'PUT', body: 'AB' });
    expect(received[0]?.headers['user-agent']).toBe('mine');
  });

  it.each([
    '127.0.0.1',
    '127.1',
    '2130706433',
    '0x7f.0.0.1',
    '0177.0.0.1',
    '0.0.0.0',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[::ffff:7f00:1]',
    '169.254.169.254',
  ])('refuses the private address %s without connecting', async (host) => {
    const { port, connections } = await receiver(200);
    const sent = post(createOutboundSend(), `http://${host}:${port}/`);
    await expect(sent).rejects.toBeInstanceOf(PrivateAddressError);
    expect(connections()).toBe(0);
  });

  it('refuses a name that stands for a private address, alone or beside a public one', async () => {
    const { port, connections } = await receiver(200);
    for (const lookup of [
      answers('127.0.0.1'),
      answers('93.184.215.14', '127.0.0.1'),
      answers('::1'),
      answers(),
    ]) {
      const sent = post(createOutboundSend({ lookup }), `http://hook.example:${port}/`);
      await expect(sent).rejects.toBeInstanceOf(PrivateAddressError);
    }
    expect(connections()).toBe(0);
  });

  it('reaches a name on an allowed network, whether Node asks for one address or all', async () => {
    const { port, received } = await receiver(200);
    const send = createOutboundSend({ allowed: ['127.0.0.0/8'], lookup: answers('127.0.0.1') });
    const usual = getDefaultAutoSelectFamily();
    onTestFinished(() => setDefaultAutoSelectFamily(usual));
    for (const all of [true, false]) {
      setDefaultAutoSelectFamily(all);
      expect(await post(send, `http://hook.example:${port}/`)).toEqual({ status: 200 });
    }
    expect(received.map(({ headers }) => headers.host)).toEqual([
      `hook.example:${port}`,
      `hook.example:${port}`,
    ]);
  });

  it('follows no redirect', async () => {
    const { port, received } = await receiver(302);
    const send = createOutboundSend({ allowed: ['127.0.0.1'] });
    expect(await post(send, `http://127.0.0.1:${port}/`)).toEqual({ status: 302 });
    expect(received).toHaveLength(1);
  });

  it('fails as the network does, and when it is called off', async () => {
    const failing = ((_name: string, _options: object, done: (error: Error) => void) =>
      done(new Error('not found'))) as unknown as typeof systemLookup;
    await expect(
      post(createOutboundSend({ lookup: failing }), 'http://hook.example/'),
    ).rejects.toThrow('not found');

    const { port, received } = await receiver();
    const controller = new AbortController();
    const send = createOutboundSend({ allowed: ['127.0.0.1'] });
    const sent = post(send, `http://127.0.0.1:${port}/`, controller.signal);
    const refused = expect(sent).rejects.toMatchObject({ name: 'AbortError' });
    await expect.poll(() => received.length).toBe(1);
    controller.abort();
    await refused;
  });
});
