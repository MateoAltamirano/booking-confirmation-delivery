import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGuestDevices } from '../src/guest-device/app.ts';
import { eventually } from './support/eventually.ts';
import { temporaryDirectory } from './support/temporary-directory.ts';

const email = {
  deliveryId: '5f0c1a52-6d0f-4c39-9d53-0d8f6d0c7a11',
  confirmationCode: 'a2b34',
  reservationId: 'R123',
  guest: 'ana@example.com',
  replacesEarlierCode: false,
};
const sms = { ...email, deliveryId: '0b7e6c1e-52c9-4a55-8f0b-3c1d5a9e2f47', guest: '+59171234567' };

async function startDevices(t: TestContext) {
  const acknowledgements: string[] = [];
  const shown: string[] = []; // a line each time that a message pops up on a device
  const server = createServer(async (request, response) => {
    const { deliveryId } = (await json(request)) as { deliveryId: string };
    if (request.url === '/acknowledgements') acknowledgements.push(deliveryId);
    response.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const directory = join(await temporaryDirectory(t), 'device');
  const start = async () => {
    const app = await createGuestDevices({
      messagesFile: join(directory, 'messages.json'),
      serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      print: (line) => line.includes('your code') && shown.push(line),
    });
    t.after(() => app.close());
    return {
      send: (path: string, payload: object) => app.inject({ method: 'POST', url: path, payload }),
      setMode: (guest: string, mode: string) => app.inject({ method: 'PUT', url: `/devices/${guest}`, payload: { mode } }),
      device: async (guest: string) => (await app.inject({ method: 'GET', url: `/devices/${guest}` })).json(),
    };
  };
  return { ...(await start()), restart: start, directory, server, acknowledgements, shown };
}

describe('simulated providers and guest devices', () => {
  test('deliver one message however often it is sent, and acknowledge every time', async (t) => {
    const { send, device, acknowledgements, shown } = await startDevices(t);

    for (let copy = 0; copy < 3; copy++) await send('/emails', email);

    await eventually('three acknowledgements', () => acknowledgements.length === 3);
    const { received } = await device('ana@example.com');
    assert.equal(received.length, 1);
    assert.equal(received[0].repeatsDropped, 2);
    assert.deepEqual(shown, ['ana@example.com gets an email: your code for R123 is a2b34']);
  });

  test('say in the message when it makes any other code useless', async (t) => {
    const { send, shown } = await startDevices(t);

    await send('/sms', { ...sms, replacesEarlierCode: true });

    const note = 'Any other code for this booking no longer works';
    assert.deepEqual(shown, [`+59171234567 gets an SMS: your code for R123 is a2b34. ${note}`]);
  });

  test('never change a message that they already accepted', async (t) => {
    const { send, device, shown } = await startDevices(t);
    await send('/sms', sms);

    await send('/emails', { ...email, deliveryId: sms.deliveryId, confirmationCode: 'x9y8z' });

    assert.equal((await device('+59171234567')).received[0].confirmationCode, 'a2b34');
    assert.equal((await device('ana@example.com')).received.length, 0);
    assert.equal(shown.length, 1);
  });

  test('take SMS and email at different addresses, and refuse the wrong kind of contact', async (t) => {
    const { send, device } = await startDevices(t);

    assert.equal((await send('/sms', sms)).statusCode, 202);
    assert.equal((await send('/emails', email)).statusCode, 202);
    assert.equal((await send('/sms', { ...email, deliveryId: 'x' })).statusCode, 400);
    assert.equal((await send('/emails', { ...sms, deliveryId: 'y' })).statusCode, 400);

    assert.equal((await device('+59171234567')).received.length, 1);
    assert.equal((await device('ana@example.com')).received.length, 1);
  });

  test('hold a message while the device is offline, then deliver it once', async (t) => {
    const { send, setMode, device, acknowledgements, shown } = await startDevices(t);
    await setMode('+59171234567', 'offline');

    for (let copy = 0; copy < 3; copy++) assert.equal((await send('/sms', sms)).statusCode, 202);
    await sleep(100);
    assert.deepEqual(await device('+59171234567'), { mode: 'offline', held: 1, received: [] });
    assert.deepEqual(acknowledgements, [], 'the provider cannot say that it arrived');

    await setMode('+59171234567', 'online');
    await eventually('the acknowledgement', () => acknowledgements.length === 1);
    await setMode('+59171234567', 'online');
    assert.equal(shown.length, 1);
    const { held, received } = await device('+59171234567');
    assert.equal(held, 0);
    assert.deepEqual(received.map(({ confirmationCode }: typeof sms) => confirmationCode), ['a2b34']);
  });

  test('still hold the message after they restart, and still recognise a repeat', async (t) => {
    const { send, setMode, restart, shown } = await startDevices(t);
    await send('/emails', email);
    await setMode('+59171234567', 'offline');
    await send('/sms', sms);

    const { send: sendAgain, setMode: setModeAgain, device } = await restart();
    assert.equal((await device('+59171234567')).held, 1);
    await setModeAgain('+59171234567', 'online');
    await sendAgain('/emails', email);

    assert.equal((await device('+59171234567')).received.length, 1);
    assert.equal((await device('ana@example.com')).received.length, 1);
    assert.equal(shown.length, 2);
  });

  test('recognise a message that was delivered before providers could hold one', async (t) => {
    const { restart, directory, shown } = await startDevices(t);
    const { deliveryId, replacesEarlierCode, ...savedByFirstVersion } = { ...email, repeatsDropped: 0 };
    await writeFile(join(directory, 'messages.json'), JSON.stringify({ [deliveryId]: savedByFirstVersion }));
    const { send, setMode, device } = await restart();

    await setMode('ana@example.com', 'online');
    await send('/emails', email);

    assert.deepEqual(shown, []);
    assert.equal((await device('ana@example.com')).received.length, 1);
  });

  test('do not acknowledge a message that they could not save', async (t) => {
    const { send, directory, acknowledgements } = await startDevices(t);
    await rm(directory, { recursive: true });

    const reply = await send('/emails', email);
    await sleep(100);

    assert.equal(reply.statusCode, 500);
    assert.deepEqual(acknowledgements, []);
  });

  test('can lose acknowledgements, however the address is written', async (t) => {
    const { send, setMode, device, acknowledgements } = await startDevices(t);
    await setMode('Ana@Example.com', 'losing-acknowledgements');
    await setMode('+59171234567', 'offline');

    await send('/emails', email);
    await send('/sms', sms);
    await setMode('+59171234567', 'losing-acknowledgements');
    await sleep(100);

    assert.deepEqual(acknowledgements, []);
    assert.equal((await device('ANA@example.com')).received.length, 1);
    assert.equal((await device('+59171234567')).received.length, 1);
  });

  test('carry on when the server cannot be reached', async (t) => {
    const { send, server, setMode } = await startDevices(t);
    server.close();

    await setMode('ana@example.com', 'online');
    const reply = await send('/emails', email);
    await sleep(100); // an error that nobody handles would fail this test

    assert.equal(reply.statusCode, 202);
  });
});
