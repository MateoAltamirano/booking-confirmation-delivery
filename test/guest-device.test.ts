import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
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
  const reconnections: string[] = [];
  const server = createServer(async (request, response) => {
    const { deliveryId, guest } = (await json(request)) as { deliveryId: string; guest: string };
    if (request.url === '/acknowledgements') acknowledgements.push(deliveryId);
    if (request.url === '/reconnections') reconnections.push(guest);
    response.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const directory = join(await temporaryDirectory(t), 'device');
  const app = await createGuestDevices({
    inboxFile: join(directory, 'inbox.json'),
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    print: () => {},
  });
  t.after(() => app.close());
  const setMode = (guest: string, mode: string) => app.inject({ method: 'PUT', url: `/devices/${guest}`, payload: { mode } });
  return { app, directory, server, acknowledgements, reconnections, setMode };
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
    const { app, acknowledgements, setMode } = await startDevices(t);
    await setMode('Ana@Example.com', 'losing-acknowledgements');

    await app.inject({ method: 'POST', url: '/confirmations', payload: confirmation });
    await sleep(100);

    assert.deepEqual(acknowledgements, []);
    assert.equal((await app.inject({ method: 'GET', url: '/devices/ANA@example.com' })).json().received.length, 1);
  });

  test('tells the server when it is back online', async (t) => {
    const { reconnections, setMode } = await startDevices(t);

    await setMode('ana@example.com', 'offline');
    await sleep(100);
    assert.deepEqual(reconnections, []);

    await setMode('ana@example.com', 'online');
    await eventually('the report arrives', () => reconnections.length > 0);
    assert.deepEqual(reconnections, ['ana@example.com']);
  });

  test('carries on when the server cannot be reached', async (t) => {
    const { app, server, setMode } = await startDevices(t);
    server.close();

    await setMode('ana@example.com', 'online');
    const reply = await app.inject({ method: 'POST', url: '/confirmations', payload: confirmation });
    await sleep(100); // an error that nobody handles would fail this test

    assert.equal(reply.statusCode, 202);
  });
});
