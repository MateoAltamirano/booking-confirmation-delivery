import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { MINUTE, TestSystem } from './support/test-system.ts';

describe('booking', () => {
  test('gives the guest a code on their device, which then finds the booking', async (t) => {
    const system = await TestSystem.start(t);

    const booked = await system.book('R123', 'ana@example.com');
    assert.equal(booked.statusCode, 201);
    assert.deepEqual(booked.json(), { reservationId: 'R123', deliveryStatus: 'pending' });

    await system.pass(0);
    assert.equal(system.devices.shown.length, 1);
    const { confirmationCode, reservationId, guest } = system.devices.shown[0]!;
    assert.deepEqual({ reservationId, guest }, { reservationId: 'R123', guest: 'ana@example.com' });

    const found = await system.get(`/${confirmationCode}`);
    assert.equal(found.statusCode, 200);
    assert.deepEqual(found.json(), {
      reservationId: 'R123',
      guest: 'a***@example.com',
      deliveryStatus: 'delivered',
      createdAt: '2026-01-01T12:00:00.000Z',
    });
  });

  test('never puts the code in the reply', async (t) => {
    const system = await TestSystem.start(t);

    const replies = [await system.book('R123', 'ana@example.com')];
    await system.pass(0);
    replies.push(await system.book('R123', 'ana@example.com'));

    const { confirmationCode } = system.devices.shown[0]!;
    for (const reply of replies) {
      assert.ok(!reply.body.includes(confirmationCode));
      assert.ok(!JSON.stringify(reply.headers).includes(confirmationCode));
    }
  });

  test('can be repeated safely: no second code and no second confirmation', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    const repeated = await system.book('R123', 'Ana@Example.com');

    assert.equal(repeated.statusCode, 200);
    assert.deepEqual(repeated.json(), { reservationId: 'R123', deliveryStatus: 'delivered' });
    await system.pass(10 * MINUTE);
    assert.equal(system.devices.shown.length, 1);
  });

  test('creates one booking when identical requests arrive at the same moment', async (t) => {
    const system = await TestSystem.start(t);

    const replies = await Promise.all(Array.from({ length: 20 }, () => system.book('R123', 'ana@example.com')));

    const statusCodes = replies.map((reply) => reply.statusCode).sort();
    assert.deepEqual(statusCodes, [...Array(19).fill(200), 201]);
    await system.pass(0);
    assert.equal(system.devices.shown.length, 1);
  });

  test('refuses to send an existing booking to a different contact', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', 'ana@example.com');

    const refused = await system.book('R123', 'eve@example.com');

    assert.equal(refused.statusCode, 409);
    assert.ok(!refused.body.includes('ana'));
    await system.pass(0);
    assert.deepEqual(system.devices.shown.map(({ guest }) => guest), ['ana@example.com']);
  });

  test('can go to a phone number, which is masked just like an email address', async (t) => {
    const system = await TestSystem.start(t);

    assert.equal((await system.book('R123', '+59171234567')).statusCode, 201);
    await system.pass(0);

    const { confirmationCode, guest } = system.devices.shown[0]!;
    assert.equal(guest, '+59171234567');
    assert.equal((await system.get(`/${confirmationCode}`)).json().guest, '***67');

    for (const number of ['+2901234', '+123456789012345']) { // the shortest and the longest
      assert.equal((await system.book(number, number)).statusCode, 201, number);
    }
  });

  test('rejects requests without a usable reservation ID and contact', async (t) => {
    const system = await TestSystem.start(t);
    const guest = 'ana@example.com';

    for (const invalid of [
      {},
      { guest },
      { reservationId: 'R123' },
      { reservationId: '', guest },
      { reservationId: 'R 123', guest },
      { reservationId: 'R'.repeat(101), guest },
      { reservationId: 123, guest },
      { reservationId: 'R123', guest: 'ana' },
      { reservationId: 'R123', guest: null },
      { reservationId: 'R123', guest: '71234567' }, // which country?
      { reservationId: 'R123', guest: '0059171234567' },
      { reservationId: 'R123', guest: '+591 71234567' }, // a second spelling would look like a different contact
      { reservationId: 'R123', guest: '+0591712345' }, // no country code starts with 0
      { reservationId: 'R123', guest: '+290123' },
      { reservationId: 'R123', guest: '+1234567890123456' },
    ]) {
      const reply = await system.post('/bookings', invalid);
      assert.equal(reply.statusCode, 400, JSON.stringify(invalid));
    }
    await system.pass(0);
    assert.equal(system.devices.pushes.length, 0);
  });

  test('gives every booking its own code, even when they compete for the last ones', async (t) => {
    const system = await TestSystem.start(t, { codeAlphabet: 'ab' }); // only 2^5 = 32 codes exist

    const replies = await Promise.all(
      Array.from({ length: 33 }, (_, index) => system.book(`R${index}`, `guest${index}@example.com`)),
    );

    assert.equal(replies.filter((reply) => reply.statusCode === 201).length, 32);
    assert.equal(replies.filter((reply) => reply.statusCode === 503).length, 1);
    await system.pass(0);
    assert.equal(new Set(system.devices.shown.map(({ confirmationCode }) => confirmationCode)).size, 32);
  });

  test('is reported as failed when it cannot be saved, and can be repeated once the disk recovers', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R1', 'ana@example.com');
    const dataDirectory = join(system.directory, 'server');

    await rm(dataDirectory, { recursive: true });
    const failed = await system.book('R2', 'ben@example.com');
    assert.equal(failed.statusCode, 500);
    assert.ok(!failed.body.includes(dirname(dataDirectory)), 'must not describe our file system');

    await mkdir(dataDirectory);
    assert.equal((await system.book('R2', 'ben@example.com')).statusCode, 201);
  });
});
