import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';
import { test } from 'node:test';
import type { Channel } from '../src/server/channel.ts';
import { MINUTE, TestSystem } from './support/test-system.ts';

const GUESTS = 200;
const seed = process.env.SEED ?? String(randomInt(1_000_000));

/** What happens to one attempt. It depends only on the seed, so a failure can be replayed. */
function fate(reservationId: string, attempt: number) {
  const [push, copy, acknowledgement] = createHash('sha256').update(`${seed}/${reservationId}/${attempt}`).digest();
  return {
    isLost: push! < 0.3 * 256,
    isDuplicated: copy! < 0.2 * 256,
    isAcknowledgementLost: acknowledgement! < 0.4 * 256,
  };
}

test('every guest receives exactly one confirmation, whatever goes wrong', async (t) => {
  t.diagnostic(`replay with SEED=${seed}`);

  const attempts = new Map<string, number>();
  const channel: Channel = {
    async push(confirmation) {
      const { reservationId, deliveryId } = confirmation;
      const attempt = (attempts.get(reservationId) ?? 0) + 1;
      attempts.set(reservationId, attempt);

      const { isLost, isDuplicated, isAcknowledgementLost } = fate(reservationId, attempt);
      if (isLost) throw new Error('unreachable');
      const copies = isDuplicated ? [confirmation, confirmation] : [confirmation];
      await Promise.all(copies.map((copy) => system.devices.receive(copy)));
      if (!isAcknowledgementLost) await system.acknowledge(deliveryId);
    },
  };
  const system = await TestSystem.start(t, { channel });

  const reservations = Array.from({ length: GUESTS }, (_, index) => `R${index}`);
  const everyone = reservations.map((reservationId) => system.book(reservationId, `${reservationId}@example.com`));
  const impatient = reservations.slice(0, 50).map((id) => system.book(id, `${id}@example.com`));
  await Promise.all([...everyone, ...impatient]);

  const pending = async () => Number((await system.get('/metrics')).body.match(/^confirmations_pending (\d+)$/m)![1]);
  let rounds = 0;
  while ((await pending()) > 0) {
    assert.ok(++rounds <= 100, 'some confirmations never got through');
    await system.pass(1.2 * MINUTE);
    if (rounds % 2 === 0) await system.restart(); // the server crashes
  }

  const { shown } = system.devices;
  assert.deepEqual(shown.map(({ reservationId }) => reservationId).sort(), [...reservations].sort());
  assert.equal(new Set(shown.map(({ confirmationCode }) => confirmationCode)).size, GUESTS);
  for (const { confirmationCode, reservationId } of shown) {
    assert.equal((await system.get(`/${confirmationCode}`)).json().reservationId, reservationId);
  }

  const total = [...attempts.values()].reduce((sum, count) => sum + count);
  assert.ok(total > GUESTS, 'nothing went wrong, so this run proved nothing');
  t.diagnostic(`${GUESTS} guests, ${total} attempts, ${Math.floor(rounds / 2)} crashes, 0 lost, 0 repeated`);
});
