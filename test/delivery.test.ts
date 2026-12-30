import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Inbox } from '../src/guest-device/inbox.ts';
import type { Channel } from '../src/server/channel.ts';
import { MINUTE, SECOND, TestSystem } from './support/test-system.ts';

describe('delivery', () => {
  test('keeps trying while the device is offline, and succeeds once it is back', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'offline';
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
    system.devices.behaviour = 'offline';
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    // From the spec: 5, 10, 20, 40, then 60 seconds, each up to 20% shorter or longer.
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
    system.devices.behaviour = 'offline';
    await system.book('R123', 'ana@example.com');
    for (let attempt = 0; attempt < 4; attempt++) await system.pass(1.2 * MINUTE);

    await system.restart();
    await system.pass(30 * SECOND);
    assert.equal(system.devices.pushes.length, 4, 'the wait before attempt 5 should survive the crash');

    system.devices.behaviour = 'online';
    await system.pass(1.2 * MINUTE);
    assert.equal(system.devices.shown.length, 1);
  });

  test('does not show a confirmation again after the device restarts', async (t) => {
    const system = await TestSystem.start(t);
    system.devices.behaviour = 'losing-acknowledgements';
    await system.book('R123', 'ana@example.com');
    await system.pass(0);

    const restartedDevice = await Inbox.open(join(system.directory, 'inbox.json'));

    assert.equal(await restartedDevice.receive(system.devices.pushes[0]!), false);
  });

  test('is not held up by another guest whose device never answers', async (t) => {
    const reached: string[] = [];
    let release = () => {};
    const channel: Channel = {
      push({ guest }) {
        reached.push(guest);
        return guest === 'silent@example.com' ? new Promise((resolve) => (release = resolve)) : Promise.resolve();
      },
    };
    const system = await TestSystem.start(t, { channel, now: Date.now });
    system.dispatcher.start();

    await system.book('R1', 'silent@example.com');
    while (reached.length === 0) await sleep(10);
    await system.book('R2', 'ana@example.com');
    await sleep(500);

    assert.deepEqual(reached, ['silent@example.com', 'ana@example.com']);
    release();
  });

  test('limits how many attempts run at the same time', async (t) => {
    let running = 0;
    let mostAtOnce = 0;
    const channel: Channel = {
      async push() {
        mostAtOnce = Math.max(mostAtOnce, ++running);
        await sleep(1);
        running--;
      },
    };
    const system = await TestSystem.start(t, { channel });
    for (let index = 0; index < 120; index++) await system.book(`R${index}`, `guest${index}@example.com`);

    await system.pass(0);

    assert.equal(mostAtOnce, 100);
  });

  test('resumes by itself after the disk fails for a while', async (t) => {
    const system = await TestSystem.start(t, { now: Date.now });
    const dataDirectory = join(system.directory, 'server');
    await system.book('R123', 'ana@example.com');

    await rm(dataDirectory, { recursive: true });
    system.dispatcher.start();
    await sleep(300);
    assert.equal(system.devices.pushes.length, 0, 'must not send what it could not save');

    await mkdir(dataDirectory);
    await sleep(500);
    assert.equal(system.devices.shown.length, 1);
  });

  test('lets attempts in progress finish when the server shuts down', async (t) => {
    let finished = false;
    const channel: Channel = {
      async push() {
        await sleep(200);
        finished = true;
      },
    };
    const system = await TestSystem.start(t, { channel, now: Date.now });
    await system.book('R123', 'ana@example.com');
    system.dispatcher.start();
    await sleep(100);

    await system.shutDown();

    assert.equal(finished, true);
  });
});
