import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProviderMessages } from '../src/guest-device/provider-messages.ts';
import type { Channel } from '../src/server/channel.ts';
import { eventually } from './support/eventually.ts';
import { MINUTE, SECOND, TestSystem } from './support/test-system.ts';

describe('delivery', () => {
  test('keeps trying while the provider cannot be reached, and succeeds once it is back', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await system.book('R123', 'ana@example.com');

    for (let attempt = 0; attempt < 100; attempt++) await system.pass(1.2 * MINUTE); // two hours
    assert.equal(system.devices.pushes.length, 100);
    assert.equal(system.devices.shown.length, 0);

    system.devices.behaviour = 'online';
    await system.pass(1.2 * MINUTE); // the longest possible wait
    assert.equal(system.devices.shown.length, 1);
  });

  test('waits longer after each attempt, but never less than it takes an acknowledgement to arrive', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    // The agreed waits are 5, 10, 20, 40, then 60 seconds, each up to 20% shorter or longer.
    let attempts = 1;
    for (const wait of [5, 10, 20, 40, 60, 60]) {
      await system.pass(0.8 * wait * SECOND - 1);
      assert.equal(system.devices.pushes.length, attempts, `too early after attempt ${attempts}`);
      await system.pass(0.4 * wait * SECOND + 1);
      assert.equal(system.devices.pushes.length, ++attempts, `too late after attempt ${attempts}`);
    }
  });

  test('shows a confirmation once, even when acknowledgements get lost', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.book('R123', 'ana@example.com');

    for (let attempt = 0; attempt < 5; attempt++) await system.pass(1.2 * MINUTE);
    system.devices.behaviour = 'online';
    await system.pass(1.2 * MINUTE);

    assert.equal(system.devices.pushes.length, 6);
    assert.equal(new Set(system.devices.pushes.map(({ deliveryId }) => deliveryId)).size, 1);
    assert.equal(system.devices.shown.length, 1);
  });

  test('stops once the confirmation is acknowledged', async (t) => {
    const system = await TestSystem.start(t);
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    for (let day = 0; day < 3; day++) await system.pass(24 * 60 * MINUTE);

    assert.equal(system.devices.pushes.length, 1);
  });

  test('accepts a late or repeated acknowledgement', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.book('R123', 'ana@example.com');
    await system.pass(0);
    await system.pass(6 * SECOND);
    const { deliveryId } = system.devices.pushes[0]!;

    assert.equal((await system.acknowledge(deliveryId)).statusCode, 204);
    assert.equal((await system.acknowledge(deliveryId)).statusCode, 204);

    await system.pass(10 * MINUTE);
    assert.equal(system.devices.pushes.length, 2);
  });

  test('refuses an acknowledgement for a delivery that does not exist', async (t) => {
    const system = await TestSystem.start(t);

    assert.equal((await system.acknowledge('00000000-0000-4000-8000-000000000000')).statusCode, 404);
    assert.equal((await system.post('/acknowledgements', {})).statusCode, 400);
  });

  test('continues after the server crashes, without starting over', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await system.book('R123', 'ana@example.com');
    for (let attempt = 0; attempt < 4; attempt++) await system.pass(1.2 * MINUTE);

    await system.restart();
    await system.pass(30 * SECOND);
    assert.equal(system.devices.pushes.length, 4, 'the wait before attempt 5 should survive the crash');

    system.devices.behaviour = 'online';
    await system.pass(1.2 * MINUTE);
    assert.equal(system.devices.shown.length, 1);
  });

  test('does not show a confirmation again after the provider restarts', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    const restartedProvider = await ProviderMessages.open(join(system.directory, 'messages.json'));

    assert.equal(await restartedProvider.receive(system.devices.pushes[0]!), 'repeat');
  });

  test('is not held up by an attempt for another guest that never gets an answer', async (t) => {
    const reached: string[] = [];
    let release = () => {};
    t.after(() => release());
    const channel: Channel = {
      push({ guest }) {
        reached.push(guest);
        return guest === 'silent@example.com' ? new Promise((resolve) => (release = resolve)) : Promise.resolve();
      },
    };
    const system = await TestSystem.start(t, { channel, now: Date.now });
    system.dispatcher.start();

    await system.book('R1', 'silent@example.com');
    await eventually('the attempt without an answer starts', () => reached.includes('silent@example.com'));
    await system.book('R2', 'ana@example.com');
    await eventually('the attempt for Ana starts', () => reached.includes('ana@example.com'));
  });

  test('never runs more than 100 attempts at the same time', async (t) => {
    let started = 0;
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    t.after(() => release());
    const channel: Channel = {
      push() {
        started++;
        return released;
      },
    };
    const system = await TestSystem.start(t, { channel, now: Date.now });
    await Promise.all(Array.from({ length: 110 }, (_, i) => system.book(`R${i}`, `guest${i}@example.com`)));

    system.dispatcher.start();
    await eventually('the first 100 attempts start', () => started >= 100);
    await sleep(600); // more than two further rounds
    assert.equal(started, 100);

    release();
    await eventually('the others follow', () => started === 110);
  });

  test('tries new bookings first when there is too much to do at once', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'unreachable';
    await Promise.all(Array.from({ length: 100 }, (_, i) => system.book(`R${i}`, `guest${i}@example.com`)));
    await system.pass(0);

    system.wait(6 * SECOND); // all 100 are due again
    await system.book('NEW', 'ana@example.com');
    await system.pass(0); // 101 are due, and there is room for 100

    const secondRound = system.devices.pushes.slice(100).map(({ reservationId }) => reservationId);
    assert.equal(secondRound.length, 100);
    assert.ok(secondRound.includes('NEW'));
  });

  test('resumes by itself after the disk fails for a while', async (t) => {
    const system = await TestSystem.start(t, { now: Date.now });
    const dataDirectory = join(system.directory, 'server');
    await system.book('R123', 'ana@example.com');

    await rm(dataDirectory, { recursive: true });
    system.dispatcher.start();
    await eventually('the failure is logged', () => system.logs.some((line) => line.includes('could not start')));
    assert.equal(system.devices.pushes.length, 0, 'must not send what it could not save');

    await mkdir(dataDirectory);
    await eventually('the confirmation arrives', () => system.devices.shown.length === 1);
  });

  test('finishes attempts in progress before shutting down, and still accepts their acknowledgements', async (t) => {
    let started = false;
    let acknowledgement = 0;
    const channel: Channel = {
      async push({ deliveryId }) {
        started = true;
        await sleep(100);
        acknowledgement = (await system.acknowledge(deliveryId)).statusCode;
      },
    };
    const system = await TestSystem.start(t, { channel, now: Date.now });
    await system.book('R123', 'ana@example.com');
    system.dispatcher.start();
    await eventually('the attempt starts', () => started);

    await system.shutDown();

    assert.equal(acknowledgement, 204);
  });
});
