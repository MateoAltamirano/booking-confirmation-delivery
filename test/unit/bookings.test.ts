import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { Bookings } from '../../src/server/bookings.ts';
import { temporaryDirectory } from '../support/temporary-directory.ts';

describe('bookings', () => {
  test('count the wait from when an attempt is saved, not from when it had to queue', async (t) => {
    let now = 0;
    const timings = { firstWaitMs: 5_000, maxWaitMs: 60_000 };
    const bookings = await Bookings.open(join(await temporaryDirectory(t), 'bookings.json'), { timings, now: () => now });

    const booked = bookings.book('R123', 'ana@example.com');
    const started = bookings.startDueAttempts(100); // queues behind the booking
    now = 3_000;
    await booked;

    const [attempt] = await started;
    assert.equal(attempt!.lastAttemptAt, 3_000);
    assert.ok(attempt!.nextAttemptAt >= 7_000, 'the shortest wait after the first attempt is 4 seconds');
  });
});
