import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { MINUTE, SECOND, TestSystem } from './support/test-system.ts';

/** Ana has two bookings and Ben has one. Their devices have been offline for so long that the waits are a minute. */
async function startWithOfflineDevices(t: TestContext) {
  const system = await TestSystem.start(t);
  system.devices.behaviour = 'unreachable';
  await system.book('ANA-1', 'ana@example.com');
  await system.book('ANA-2', 'ana@example.com');
  await system.book('BEN-1', 'ben@example.com');
  for (let attempt = 0; attempt < 6; attempt++) await system.pass(1.2 * MINUTE);
  system.devices.pushes.length = 0;
  return system;
}

describe('a device that reports it is back online', () => {
  test('gets everything that is waiting for its guest at once', async (t) => {
    const system = await startWithOfflineDevices(t);
    system.devices.behaviour = 'online';
    system.wait(4 * SECOND);

    assert.equal((await system.reconnect('Ana@Example.com')).statusCode, 204);
    await system.pass(0);

    const shown = system.devices.shown.map(({ reservationId }) => reservationId);
    assert.deepEqual(shown.sort(), ['ANA-1', 'ANA-2'], "Ben's device has not reported anything");
  });

  test('cannot cause an attempt within 4 seconds of the last one, or delay the next, however often it reports', async (t) => {
    const system = await startWithOfflineDevices(t);

    for (let reports = 0; reports < 39; reports++) {
      await system.reconnect('ben@example.com');
      await system.pass(100);
    }
    assert.equal(system.devices.pushes.length, 0, 'an attempt may still be in progress for 3 seconds');

    await system.reconnect('ben@example.com');
    await system.pass(100);
    assert.deepEqual(system.devices.pushes.map(({ reservationId }) => reservationId), ['BEN-1']);
  });

  test('causes no work when nothing can be brought forward, so repeating it is harmless', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('DELIVERED', 'ana@example.com');
    await system.pass(0);
    system.devices.behaviour = 'unreachable';
    await system.book('PENDING', 'ben@example.com');
    await system.pass(0);
    await system.reconnect('ben@example.com');
    const lastSaved = async () => (await stat(join(system.directory, 'server', 'bookings.json'))).mtimeMs;
    const before = await lastSaved();

    for (const guest of ['ana@example.com', 'ben@example.com', 'nobody@example.com']) await system.reconnect(guest);

    assert.equal(await lastSaved(), before);
  });

  test('gets the same answer whether or not its guest has a booking', async (t) => {
    const system = await startWithOfflineDevices(t);
    const answer = async (guest: string) => {
      const { statusCode, body, headers } = await system.reconnect(guest);
      return { statusCode, body, headers: Object.keys(headers) };
    };

    assert.deepEqual(await answer('nobody@example.com'), await answer('ana@example.com'));
  });

  test('has to say whose device it is', async (t) => {
    const system = await TestSystem.start(t);
    assert.equal((await system.post('/reconnections', {})).statusCode, 400);
    assert.equal((await system.reconnect('ana')).statusCode, 400);
  });
});
