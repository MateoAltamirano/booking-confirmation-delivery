import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { Bookings } from '../../src/server/bookings.ts';
import { temporaryDirectory } from '../support/temporary-directory.ts';

describe('bookings', () => {
  test('count the wait from when an attempt is saved, not from when it had to queue', async (t) => {
    let now = 0;
    const bookings = await Bookings.open(join(await temporaryDirectory(t), 'bookings.json'), { now: () => now });

    const booked = bookings.book('R123', 'ana@example.com');
    const started = bookings.startDueAttempts(100, () => 5_000); // queues behind the booking
    now = 3_000;
    await booked;

    assert.equal((await started)[0]!.nextAttemptAt, 8_000);
  });
});
