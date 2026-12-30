import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGuestDevices } from '../src/guest-device/app.ts';
import { eventually } from './support/eventually.ts';
import { temporaryDirectory } from './support/temporary-directory.ts';

const confirmation = {
  deliveryId: '5f0c1a52-6d0f-4c39-9d53-0d8f6d0c7a11',
  confirmationCode: 'a2b34',
  reservationId: 'R123',
  guest: 'ana@example.com',
};

async function startDevices(t: TestContext) {
  const acknowledgements: string[] = [];
  const server = createServer((request, response) => {
    acknowledgements.push(request.url!);
    response.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const directory = join(await temporaryDirectory(t), 'device');
  const app = await createGuestDevices({
    inboxFile: join(directory, 'inbox.json'),
    acknowledgementsUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/acknowledgements`,
    print: () => {},
  });
  t.after(() => app.close());
  return { app, directory, acknowledgements };
}

describe('simulated guest device', () => {
  test('acknowledges every copy, but keeps the confirmation once', async (t) => {
    const { app, acknowledgements } = await startDevices(t);

    for (let copy = 0; copy < 3; copy++) await app.inject({ method: 'POST', url: '/confirmations', payload: confirmation });

    await eventually('three acknowledgements', () => acknowledgements.length === 3);
    const { received } = (await app.inject({ method: 'GET', url: '/devices/ana@example.com' })).json();
    assert.equal(received.length, 1);
    assert.equal(received[0].repeatsDropped, 2);
  });

  test('does not acknowledge a confirmation that it could not save', async (t) => {
    const { app, directory, acknowledgements } = await startDevices(t);
    await rm(directory, { recursive: true });

    const reply = await app.inject({ method: 'POST', url: '/confirmations', payload: confirmation });
    await sleep(100);

    assert.equal(reply.statusCode, 500);
    assert.deepEqual(acknowledgements, []);
  });

  test('can lose its acknowledgements, however the address is written', async (t) => {
    const { app, acknowledgements } = await startDevices(t);
    await app.inject({ method: 'PUT', url: '/devices/Ana@Example.com', payload: { mode: 'losing-acknowledgements' } });

    await app.inject({ method: 'POST', url: '/confirmations', payload: confirmation });
    await sleep(100);

    assert.deepEqual(acknowledgements, []);
    assert.equal((await app.inject({ method: 'GET', url: '/devices/ANA@example.com' })).json().received.length, 1);
  });
});
