import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readConfig } from '../../src/server/config.ts';

describe('settings', () => {
  test('have the agreed timings by default', () => {
    const { timings, pushTimeoutMs } = readConfig({});
    assert.deepEqual(timings, { firstWaitMs: 5_000, maxWaitMs: 60_000, overdueAfterMs: 600_000 });
    assert.equal(pushTimeoutMs, 3_000);
  });

  test('can be changed through environment variables', () => {
    const config = readConfig({ PORT: '8080', FIRST_WAIT_MS: '10000', GUEST_DEVICE_URL: 'http://device.test/push' });
    assert.equal(config.port, 8080);
    assert.equal(config.timings.firstWaitMs, 10_000);
    assert.equal(config.guestDeviceUrl, 'http://device.test/push');
  });

  test('are refused by name when they make no sense', () => {
    for (const value of ['', 'soon', '-1', '0', '1.5']) {
      assert.throws(() => readConfig({ MAX_WAIT_MS: value }), /MAX_WAIT_MS/, JSON.stringify(value));
    }
    for (const value of ['device', 'localhost:4000/confirmations', 'ftp://device.test/']) {
      assert.throws(() => readConfig({ GUEST_DEVICE_URL: value }), /GUEST_DEVICE_URL/, value);
    }
  });

  test('are refused when two attempts at the same delivery could overlap', () => {
    // The shortest wait is 20% less than 5 seconds.
    assert.throws(() => readConfig({ PUSH_TIMEOUT_MS: '4000' }), /PUSH_TIMEOUT_MS/);
    assert.throws(() => readConfig({ MAX_WAIT_MS: '3000' }), /PUSH_TIMEOUT_MS/);
    assert.doesNotThrow(() => readConfig({ PUSH_TIMEOUT_MS: '3999' }));
  });
});
