import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { describe, test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { byContact, type Channel, WebhookChannel } from '../../src/server/channel.ts';

const confirmation = {
  deliveryId: '5f0c1a52-6d0f-4c39-9d53-0d8f6d0c7a11',
  confirmationCode: 'a2b34',
  reservationId: 'R123',
  guest: 'ana@example.com',
  replacesEarlierCode: false,
};

async function listen(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/confirmations`;
}

describe('webhook channel', () => {
  test('posts the confirmation as JSON', async (t) => {
    let received: unknown;
    const url = await listen(t, async (request, response) => {
      received = await json(request);
      response.writeHead(202).end();
    });

    await new WebhookChannel(url, 1_000).push(confirmation);

    assert.deepEqual(received, confirmation);
  });

  test('fails when the provider answers with an error', async (t) => {
    const url = await listen(t, (_request, response) => response.writeHead(503).end());
    await assert.rejects(new WebhookChannel(url, 1_000).push(confirmation), /503/);
  });

  test('does not follow redirects, so the code never goes to another address', async (t) => {
    let isLeaked = false;
    const elsewhere = await listen(t, (_request, response) => {
      isLeaked = true;
      response.writeHead(202).end();
    });
    const url = await listen(t, (_request, response) => response.writeHead(307, { location: elsewhere }).end());

    await assert.rejects(new WebhookChannel(url, 1_000).push(confirmation));
    assert.equal(isLeaked, false);
  });

  test('gives up on a provider that accepts the connection but never answers', async (t) => {
    const url = await listen(t, () => {});
    await assert.rejects(new WebhookChannel(url, 50).push(confirmation), { name: 'TimeoutError' });
  });

  test('fails when nothing is listening', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    await promisify(server.close.bind(server))();

    await assert.rejects(new WebhookChannel(`http://127.0.0.1:${port}/`, 1_000).push(confirmation), (error: Error) => {
      assert.equal((error.cause as NodeJS.ErrnoException).code, 'ECONNREFUSED');
      return true;
    });
  });
});

describe('channel by contact', () => {
  test('sends to a phone number by SMS and to an email address by email', async () => {
    const sent: string[] = [];
    const recording = (name: string): Channel => ({ push: async ({ guest }) => void sent.push(`${name} to ${guest}`) });
    const channel = byContact({ sms: recording('SMS'), email: recording('email') });

    await channel.push({ ...confirmation, guest: '+59171234567' });
    await channel.push({ ...confirmation, guest: 'ana@example.com' });

    assert.deepEqual(sent, ['SMS to +59171234567', 'email to ana@example.com']);
  });
});
