import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TestSystem } from './support/test-system.ts';

describe('looking up a booking', () => {
  test('works with the code in upper or lower case', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', 'ana@example.com');
    await system.pass(0);
    const { confirmationCode } = system.devices.shown[0]!;

    for (const typed of [confirmationCode, confirmationCode.toUpperCase()]) {
      assert.equal((await system.get(`/${typed}`)).json().reservationId, 'R123');
    }
  });

  test('gives the same answer for an unknown and a malformed code', async (t) => {
    const system = await TestSystem.start(t);

    const unknown = await system.get('/a2b34');
    const malformed = await system.get('/not-a-code');

    assert.equal(unknown.statusCode, 404);
    assert.equal(malformed.statusCode, 404);
    assert.equal(malformed.body, unknown.body);
  });

  test('is limited per minute, so that codes cannot be guessed quickly', async (t) => {
    const system = await TestSystem.start(t, { lookupsPerMinute: 3 });

    const statusCodes = [];
    for (let guess = 0; guess < 4; guess++) statusCodes.push((await system.get('/a2b34')).statusCode);

    assert.deepEqual(statusCodes, [404, 404, 404, 429]);
    assert.equal((await system.book('R123', 'ana@example.com')).statusCode, 201, 'bookings are not limited');
  });

  test('does not answer HEAD requests, which would get around the limit', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    assert.equal((await system.head(`/${system.devices.shown[0]!.confirmationCode}`)).statusCode, 404);
  });

  test('never leaves a code, contact or delivery ID in the logs', async (t) => {
    const system = await TestSystem.start(t, { lookupsPerMinute: 3 });
    await system.book('R123', 'ana@example.com');
    await system.pass(0);
    const { confirmationCode } = system.devices.shown[0]!;

    await system.get(`/${confirmationCode}`);
    await system.get(`/${confirmationCode.toUpperCase()}?from=email`);
    await system.get(`/${confirmationCode}/`);
    await system.get(`/${confirmationCode}/details`);
    await system.post('/bookings', { reservationId: 'R123', guest: 'ana@example.com', extra: confirmationCode });
    await system.post('/bookings', { reservationId: 'R 9', guest: 'ana@example.com' });

    system.devices.behaviour = 'losing-acknowledgements';
    await system.book('R456', '+59171234567');
    await system.pass(0);
    await system.changeContact('R456', 'ana.new@example.com');
    await system.changeContact('R456', 'ana.new');
    await system.pass(0);
    const { shown } = system.devices;
    await system.acknowledge(shown[1]!.deliveryId); // of the replaced confirmation
    for (const { confirmationCode } of shown) await system.get(`/${confirmationCode}`); // the last ones hit the limit

    const logs = system.logs.join('').toLowerCase();
    assert.ok(logs.includes('r123'), 'the logs should still say which reservation they are about');
    assert.equal(shown.length, 3);
    for (const { confirmationCode, deliveryId, guest } of shown) {
      for (const secret of [confirmationCode, deliveryId, guest]) {
        assert.ok(!logs.includes(secret), `found ${secret} in the logs`);
      }
    }
  });
});
