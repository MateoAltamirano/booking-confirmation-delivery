import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { shortestWait, waitAfterAttempt } from '../../src/server/retry-wait.ts';

const timings = { firstWaitMs: 5_000, maxWaitMs: 60_000 };
const waits = (attempts: number[], random: number) =>
  attempts.map((attempt) => waitAfterAttempt(attempt, timings, () => random));

describe('wait after an attempt', () => {
  test('doubles from 5 seconds up to 60, then stays there', () => {
    assert.deepEqual(waits([1, 2, 3, 4, 5, 6], 0.5), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  test('is still 60 seconds after thousands of attempts', () => {
    assert.deepEqual(waits([5_000], 0.5), [60_000]);
  });

  test('varies by up to 20% either way, so guests are not all retried at once', () => {
    assert.deepEqual(waits([1, 5], 0), [4_000, 48_000]);
    assert.deepEqual(waits([1, 5], 1), [6_000, 72_000]);
  });

  test('is never below the shortest wait, whichever limit is lower', () => {
    assert.equal(shortestWait(timings), 4_000);
    assert.equal(shortestWait({ firstWaitMs: 5_000, maxWaitMs: 1_000 }), 800);
    assert.equal(waitAfterAttempt(1, { firstWaitMs: 5_000, maxWaitMs: 1_000 }, () => 0), 800);
  });
});
