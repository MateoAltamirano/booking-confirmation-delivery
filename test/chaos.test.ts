import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';
import { test } from 'node:test';
import type { Channel } from '../src/server/channel.ts';
import { MINUTE, TestSystem } from './support/test-system.ts';

const GUESTS = 200;
const seed = process.env.SEED ?? String(randomInt(1_000_000));

/** Random numbers from 0 to 1 that depend only on the seed and the name, so a failure can be replayed. */
function chances(name: string): number[] {
  return [...createHash('sha256').update(`${seed}/${name}`).digest()].map((byte) => byte / 256);
}

/** What happens to one attempt, and the contact that the guest changes to while it is on its way, if any. */
function fate(reservationId: string, attempt: number) {
  const [push, copy, acknowledgement, change] = chances(`${reservationId}/${attempt}`);
  const phone = `+591${7_000_000 + Number(reservationId.slice(1)) * 1_000 + attempt}`;
  const email = `${reservationId}.${attempt}@example.com`.toLowerCase();
  return {
    newContact: change! < 0.06 ? phone : change! < 0.12 ? email : undefined,
    isLost: push! < 0.3,
    isDuplicated: copy! < 0.2,
    isAcknowledgementLost: acknowledgement! < 0.4,
  };
}

test('every guest ends up with exactly one working code, whatever goes wrong', async (t) => {
  t.diagnostic(`replay with SEED=${seed}`);

  const contacts = new Map(Array.from({ length: GUESTS }, (_, index) => [`R${index}`, `r${index}@example.com`]));
  const attempts = new Map<string, number>();
  const changes: number[] = [];
  const channel: Channel = {
    async push(confirmation) {
      const { reservationId, deliveryId } = confirmation;
      const attempt = (attempts.get(reservationId) ?? 0) + 1;
      attempts.set(reservationId, attempt);

      const { newContact, isLost, isDuplicated, isAcknowledgementLost } = fate(reservationId, attempt);
      if (newContact) {
        contacts.set(reservationId, newContact);
        changes.push((await system.changeContact(reservationId, newContact)).statusCode);
      }
      if (isLost) throw new Error('unreachable');
      const copies = isDuplicated ? [confirmation, confirmation] : [confirmation];
      await Promise.all(copies.map((copy) => system.devices.receive(copy)));
      if (!isAcknowledgementLost) await system.acknowledge(deliveryId);
    },
  };
  const system = await TestSystem.start(t, { channel });

  const everyone = [...contacts].map(([reservationId, contact]) => system.book(reservationId, contact));
  const impatient = [...contacts].slice(0, 50).map(([reservationId, contact]) => system.book(reservationId, contact));
  await Promise.all([...everyone, ...impatient]);

  const pending = async () => Number((await system.get('/metrics')).body.match(/^confirmations_pending (\d+)$/m)![1]);
  let rounds = 0;
  while ((await pending()) > 0) {
    assert.ok(++rounds <= 100, 'some confirmations never got through');
    await system.pass(1.2 * MINUTE);
    if (rounds % 2 === 0) await system.restart(); // the server crashes
  }

  const { shown } = system.devices;
  assert.equal(new Set(shown.map(({ confirmationCode }) => confirmationCode)).size, shown.length, 'one arrived twice');

  const working: [string, string][] = [];
  for (const { confirmationCode, guest } of shown) {
    const found = await system.get(`/${confirmationCode}`);
    if (found.statusCode === 200) working.push([found.json().reservationId, guest]);
  }
  assert.deepEqual(working.sort(), [...contacts].sort(), 'each guest has one working code, at the latest contact');

  const total = [...attempts.values()].reduce((sum, count) => sum + count);
  const worthless = shown.length - working.length;
  assert.deepEqual(new Set(changes), new Set([200]), 'every change should have been accepted');
  assert.ok(total > GUESTS && worthless > 0, 'nothing went wrong, so this run proved nothing');
  t.diagnostic(
    `${GUESTS} guests, ${total} attempts, ${changes.length} contact changes, ${Math.floor(rounds / 2)} crashes: ` +
      `0 lost, 0 repeated, ${worthless} old contacts left with a code that no longer works`,
  );
});
