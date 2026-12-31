import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MINUTE, SECOND, TestSystem } from './support/test-system.ts';

describe('support view', () => {
  test('tells whether the guest got the confirmation, without showing the code', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    const pending = await system.get('/bookings/R123');
    const { nextAttemptAt, ...rest } = pending.json();
    assert.deepEqual(rest, {
      reservationId: 'R123',
      deliveryStatus: 'pending',
      guest: 'a***@example.com',
      createdAt: '2026-01-01T12:00:00.000Z',
      contactChangedAt: null,
      overdue: false,
      attempts: 1,
      deliveredAt: null,
    });
    const wait = Date.parse(nextAttemptAt) - Date.parse('2026-01-01T12:00:00.000Z');
    assert.ok(wait >= 4 * SECOND && wait <= 6 * SECOND);
    assert.ok(!pending.body.includes(system.devices.shown[0]!.confirmationCode));

    system.devices.behaviour = 'online';
    await system.pass(6 * SECOND);
    const delivered = (await system.get('/bookings/R123')).json();
    assert.equal(delivered.deliveryStatus, 'delivered');
    assert.equal(delivered.deliveredAt, '2026-01-01T12:00:06.000Z');
    assert.equal(delivered.nextAttemptAt, null);
  });

  test('flags a delivery as overdue after 10 minutes, and keeps trying', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await system.book('R123', 'ana@example.com');
    const isOverdue = async () => (await system.get('/bookings/R123')).json().overdue;

    await system.pass(10 * MINUTE - 1);
    assert.equal(await isOverdue(), false);
    await system.pass(1);
    assert.equal(await isOverdue(), true);

    system.devices.behaviour = 'online';
    await system.pass(1.2 * MINUTE);
    assert.equal(system.devices.shown.length, 1);
    assert.equal(await isOverdue(), false);
  });

  test('does not know a reservation that was never booked', async (t) => {
    const system = await TestSystem.start(t);
    assert.equal((await system.get('/bookings/R999')).statusCode, 404);
  });
});

describe('operations', () => {
  test('metrics count pending, overdue and delivered confirmations', async (t) => {
    const system = await TestSystem.start(t);
    const metrics = async () => {
      const lines = (await system.get('/metrics')).body.split('\n').filter((line) => line && !line.startsWith('#'));
      return Object.fromEntries(lines.map((line) => line.split(' ')));
    };

    await system.book('R1', 'ana@example.com');
    await system.pass(0);
    system.devices.behaviour = 'unreachable';
    await system.book('R2', 'ben@example.com');
    await system.pass(10 * MINUTE);
    await system.book('R3', 'eva@example.com');

    assert.deepEqual(await metrics(), {
      confirmations_pending: '2',
      confirmations_overdue: '1',
      confirmations_delivered: '1',
    });
  });

  test('the health check answers while the server is running', async (t) => {
    const system = await TestSystem.start(t);
    assert.equal((await system.get('/healthz')).statusCode, 200);
  });

  test('a route that would hide a confirmation code is refused', async (t) => {
    const system = await TestSystem.start(t);
    assert.throws(() => system.addRoute('/stats'), /would hide/);
    assert.doesNotThrow(() => system.addRoute('/statistics'));
  });
});
