import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Channel } from '../src/server/channel.ts';
import { eventually } from './support/eventually.ts';
import { temporaryDirectory } from './support/temporary-directory.ts';
import { MINUTE, SECOND, TestSystem } from './support/test-system.ts';

const PHONE = '+59171234567';
const EMAIL = 'ana@example.com';

/** Books R123 for a phone that gets the code, while the acknowledgement gets lost. */
async function bookWithLostAcknowledgement(system: TestSystem) {
  system.devices.behaviour = 'losing-acknowledgements';
  await system.book('R123', PHONE);
  await system.pass(0);
  system.devices.behaviour = 'online';
  return system.devices.shown[0]!;
}

/** Which of the codes that ever reached a screen still open a booking, and on whose device they are. */
async function workingCodes(system: TestSystem) {
  const working = [];
  for (const { confirmationCode, guest } of system.devices.shown) {
    if ((await system.get(`/${confirmationCode}`)).statusCode === 200) working.push({ confirmationCode, guest });
  }
  return working;
}

describe('changing the contact', () => {
  test('sends a new code to the new contact at once, and nothing more to the old one', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await system.book('R123', PHONE);
    for (let attempt = 0; attempt < 6; attempt++) await system.pass(1.2 * MINUTE); // the waits are a minute by now
    const { confirmationCode: oldCode } = system.devices.pushes[0]!;
    system.devices.pushes.length = 0;
    system.devices.behaviour = 'online';

    const changed = await system.changeContact('R123', 'Ana@Example.com');
    assert.equal(changed.statusCode, 200);
    assert.deepEqual(changed.json(), { reservationId: 'R123', deliveryStatus: 'pending' });
    await system.pass(0);
    for (let day = 0; day < 3; day++) await system.pass(24 * 60 * MINUTE);

    assert.deepEqual(system.devices.pushes.map(({ guest }) => guest), [EMAIL]);
    const { confirmationCode } = system.devices.shown[0]!;
    assert.notEqual(confirmationCode, oldCode);
    assert.ok(!changed.body.includes(confirmationCode));
    assert.equal((await system.get(`/${confirmationCode}`)).json().guest, 'a***@example.com');
  });

  test('leaves an old contact that already has the code with one that no longer works', async (t) => {
    const system = await TestSystem.start(t);
    const old = await bookWithLostAcknowledgement(system);

    await system.changeContact('R123', EMAIL);
    await system.pass(0);

    const { shown } = system.devices;
    assert.deepEqual(shown.map(({ guest }) => guest), [PHONE, EMAIL]);
    assert.notEqual(shown[0]!.confirmationCode, shown[1]!.confirmationCode, 'the same confirmation arrived twice');
    assert.deepEqual(await workingCodes(system), [{ confirmationCode: shown[1]!.confirmationCode, guest: EMAIL }]);
    const unknown = await system.get('/zzzzz');
    assert.equal((await system.get(`/${old.confirmationCode}`)).body, unknown.body, 'must not tell that it ever worked');
  });

  test('makes a message that is still on its way to the old contact worthless', async (t) => {
    let isOnItsWay = false;
    let arrive = () => {};
    const channel: Channel = {
      async push(confirmation) {
        if (confirmation.guest === PHONE) {
          isOnItsWay = true;
          await new Promise<void>((resolve) => (arrive = resolve));
        }
        await system.devices.push(confirmation);
      },
    };
    const system: TestSystem = await TestSystem.start(t, { channel });
    await system.book('R123', PHONE);
    const attempt = system.pass(0);
    await eventually('the SMS is on its way', () => isOnItsWay);

    await system.changeContact('R123', EMAIL);
    arrive();
    await attempt; // the SMS arrives after the change, and is even acknowledged

    assert.equal((await system.get('/bookings/R123')).json().deliveryStatus, 'pending');
    await system.pass(0);
    assert.equal(system.devices.shown.length, 2);
    assert.deepEqual((await workingCodes(system)).map(({ guest }) => guest), [EMAIL]);
  });

  test('ignores a late acknowledgement for the old confirmation, without an error', async (t) => {
    const system = await TestSystem.start(t);
    const { deliveryId } = await bookWithLostAcknowledgement(system);
    await system.changeContact('R123', EMAIL);

    for (const again of [false, true]) {
      if (again) await system.restart();
      assert.equal((await system.acknowledge(deliveryId)).statusCode, 204);
      assert.equal((await system.get('/bookings/R123')).json().deliveryStatus, 'pending');
    }

    await system.pass(0);
    assert.deepEqual((await workingCodes(system)).map(({ guest }) => guest), [EMAIL]);
    assert.equal((await system.get('/bookings/R123')).json().deliveryStatus, 'delivered');
  });

  test('can go back to the first contact, which then gets another code', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.changeContact('R123', EMAIL);
    await system.pass(0);
    await system.changeContact('R123', PHONE);
    await system.pass(0);

    const { shown } = system.devices;
    assert.deepEqual(shown.map(({ guest }) => guest), [PHONE, EMAIL, PHONE]);
    assert.deepEqual(await workingCodes(system), [{ confirmationCode: shown[2]!.confirmationCode, guest: PHONE }]);
  });

  test('tells the guest that the new code replaces any earlier one, in every attempt', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.changeContact('R123', EMAIL);
    await system.pass(0);
    await system.pass(6 * SECOND);

    const [first, second, repeat] = system.devices.pushes;
    assert.equal(first!.replacesEarlierCode, false);
    assert.equal(second!.replacesEarlierCode, true);
    assert.deepEqual(repeat, second, 'a provider may refuse a known delivery ID with different contents');
  });

  test('can be repeated safely: no other code and no other message, even after it was delivered', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);
    await Promise.all(Array.from({ length: 10 }, () => system.changeContact('R123', EMAIL)));
    await system.pass(0);

    const repeated = await system.changeContact('R123', 'ANA@example.com');

    assert.equal(repeated.statusCode, 200);
    assert.deepEqual(repeated.json(), { reservationId: 'R123', deliveryStatus: 'delivered' });
    await system.pass(10 * MINUTE);
    assert.deepEqual(system.devices.shown.map(({ guest }) => guest), [PHONE, EMAIL]);
    assert.equal((await workingCodes(system)).length, 1);
  });

  test('is refused once the confirmation is acknowledged, and the code keeps working', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', PHONE);
    await system.pass(0);

    const refused = await system.changeContact('R123', EMAIL);

    assert.equal(refused.statusCode, 409);
    assert.ok(!refused.body.includes('67'), 'must not reveal the contact');
    await system.pass(10 * MINUTE);
    assert.equal(system.devices.pushes.length, 1);
    assert.deepEqual((await workingCodes(system)).map(({ guest }) => guest), [PHONE]);
  });

  test('cannot be undone by a late repeat of the original booking request', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);
    await system.changeContact('R123', EMAIL);

    assert.equal((await system.book('R123', PHONE)).statusCode, 409);
    assert.equal((await system.book('R123', EMAIL)).statusCode, 200);

    await system.pass(0);
    assert.deepEqual((await workingCodes(system)).map(({ guest }) => guest), [EMAIL]);
  });

  test('is refused for an unknown reservation or an unusable contact', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', PHONE);

    assert.equal((await system.changeContact('R999', EMAIL)).statusCode, 404);
    for (const invalid of ['', 'ana', '71234567', '+591 71234567', null, undefined]) {
      assert.equal((await system.changeContact('R123', invalid as string)).statusCode, 400, String(invalid));
    }

    await system.pass(0);
    assert.deepEqual(system.devices.pushes.map(({ guest }) => guest), [PHONE]);
  });

  test('leaves the old confirmation as it was when it fails', async (t) => {
    const system = await TestSystem.start(t, { codeAlphabet: 'ab' }); // only 2^5 = 32 codes exist
    const dataDirectory = join(system.directory, 'server');
    await system.book('R123', PHONE);

    await rm(dataDirectory, { recursive: true });
    assert.equal((await system.changeContact('R123', EMAIL)).statusCode, 500);
    await mkdir(dataDirectory);

    for (let i = 1; i < 32; i++) await system.book(`R${i}`, `guest${i}@example.com`);
    assert.equal((await system.changeContact('R123', EMAIL)).statusCode, 503);

    await system.pass(0);
    const shown = system.devices.shown.filter(({ reservationId }) => reservationId === 'R123');
    assert.deepEqual(shown.map(({ guest }) => guest), [PHONE]);
    assert.equal((await workingCodes(system)).length, 32);
  });

  test('never frees an old code, neither for another booking nor for a later change', async (t) => {
    const system = await TestSystem.start(t, { codeAlphabet: 'ab' }); // only 2^5 = 32 codes exist
    await system.book('R123', PHONE);
    for (let change = 1; change < 32; change++) {
      assert.equal((await system.changeContact('R123', `ana${change}@example.com`)).statusCode, 200);
    }

    await system.restart();

    assert.equal((await system.book('R456', EMAIL)).statusCode, 503);
    assert.equal((await system.changeContact('R123', EMAIL)).statusCode, 503);
  });

  test('ends with one working code when several changes arrive together', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);

    const contacts = Array.from({ length: 10 }, (_, i) => `+5917123456${i}`);
    const replies = await Promise.all(contacts.map((contact) => system.changeContact('R123', contact)));
    assert.ok(replies.every(({ statusCode }) => statusCode === 200));

    await system.pass(0);
    assert.equal(system.devices.shown.length, 2);
    assert.equal((await workingCodes(system)).length, 1);
  });

  test('has one clear result when an acknowledgement arrives at the same moment', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'losing-acknowledgements';
    const outcomes = new Set<number>();

    for (let i = 0; i < 10; i++) {
      const reservationId = `R${i}`;
      await system.book(reservationId, PHONE);
      await system.pass(0);
      const { deliveryId, confirmationCode } = system.devices.shown.find((shown) => shown.reservationId === reservationId)!;
      const requests = [() => system.acknowledge(deliveryId), () => system.changeContact(reservationId, EMAIL)];
      if (i % 2) requests.reverse();

      const statusCodes = (await Promise.all(requests.map((send) => send()))).map(({ statusCode }) => statusCode);

      const isChanged = statusCodes.includes(200);
      assert.deepEqual(statusCodes.sort(), isChanged ? [200, 204] : [204, 409]);
      const { deliveryStatus } = (await system.get(`/bookings/${reservationId}`)).json();
      assert.equal(deliveryStatus, isChanged ? 'pending' : 'delivered');
      assert.equal((await system.get(`/${confirmationCode}`)).statusCode, isChanged ? 404 : 200);
      outcomes.add(isChanged ? 200 : 409);
    }
    assert.equal(outcomes.size, 2, 'both orders should have been tried');
  });

  test('survives a crash of the server', async (t) => {
    const system = await TestSystem.start(t);
    const old = await bookWithLostAcknowledgement(system);
    await system.changeContact('R123', EMAIL);

    await system.restart();
    await system.pass(0);

    assert.equal((await system.get(`/${old.confirmationCode}`)).statusCode, 404);
    assert.deepEqual((await workingCodes(system)).map(({ guest }) => guest), [EMAIL]);
  });

  test('deletes the old contact, which may belong to a stranger', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);
    const saved = () => readFile(join(system.directory, 'server', 'bookings.json'), 'utf8');
    assert.ok((await saved()).includes(PHONE));

    await system.changeContact('R123', EMAIL);

    assert.ok(!(await saved()).includes(PHONE));
  });

  test('works for a booking that was saved before contacts could change', async (t) => {
    const dataFile = join(await temporaryDirectory(t), 'bookings.json');
    const createdAt = Date.parse('2026-01-01T11:55:00.000Z');
    const saved = {
      confirmationCode: 'a2b34',
      reservationId: 'R123',
      contact: 'ana.old@example.com',
      createdAt,
      deliveryId: '5f0c1a52-6d0f-4c39-9d53-0d8f6d0c7a11',
      attempts: 7,
      lastAttemptAt: createdAt + 4 * MINUTE,
      nextAttemptAt: createdAt + 5 * MINUTE,
      deliveredAt: null,
    };
    await writeFile(dataFile, JSON.stringify({ a2b34: saved }));
    const system = await TestSystem.start(t, { dataFile });

    const before = (await system.get('/bookings/R123')).json();
    assert.deepEqual([before.attempts, before.contactChangedAt], [7, null]);
    await system.changeContact('R123', EMAIL);
    await system.pass(0);

    assert.equal((await system.get('/a2b34')).statusCode, 404);
    assert.deepEqual((await workingCodes(system)).map(({ guest }) => guest), [EMAIL]);
  });
});

describe('support view after the contact changed', () => {
  test('shows when that was, and starts over with the attempts and the 10 minutes until overdue', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await system.book('R123', PHONE);
    for (let attempt = 0; attempt < 10; attempt++) await system.pass(1.2 * MINUTE);
    const support = async () => (await system.get('/bookings/R123')).json();
    assert.equal((await support()).overdue, true);

    await system.changeContact('R123', EMAIL);
    assert.deepEqual(await support(), {
      reservationId: 'R123',
      deliveryStatus: 'pending',
      guest: 'a***@example.com',
      createdAt: '2026-01-01T12:00:00.000Z',
      contactChangedAt: '2026-01-01T12:12:00.000Z',
      overdue: false,
      attempts: 0,
      nextAttemptAt: '2026-01-01T12:12:00.000Z',
      deliveredAt: null,
    });

    await system.pass(10 * MINUTE - 1);
    assert.equal((await support()).overdue, false);
    await system.pass(1);
    assert.equal((await support()).overdue, true);
  });

  test('starts over with every other contact, but not when a change is repeated', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    const support = async () => (await system.get('/bookings/R123')).json();
    await system.book('R123', PHONE);
    await system.changeContact('R123', EMAIL);
    await system.pass(9 * MINUTE);

    const before = await support();
    await system.changeContact('R123', EMAIL);
    assert.equal(before.attempts, 1);
    assert.deepEqual(await support(), before);

    await system.changeContact('R123', PHONE);
    await system.pass(10 * MINUTE - 1);
    const after = await support();
    assert.equal(after.attempts, 1);
    assert.equal(after.contactChangedAt, '2026-01-01T12:09:00.000Z');
    assert.equal(after.overdue, false);
    await system.pass(1);
    assert.equal((await support()).overdue, true);
  });

  test('counts the booking once in the metrics', async (t) => {
    const system = await TestSystem.start(t);
    await bookWithLostAcknowledgement(system);
    await system.changeContact('R123', EMAIL);
    await system.changeContact('R123', PHONE);

    const { body } = await system.get('/metrics');
    assert.match(body, /^confirmations_pending 1$/m);
    assert.match(body, /^confirmations_overdue 0$/m);
    assert.match(body, /^confirmations_delivered 0$/m);
  });
});
