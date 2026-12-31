import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readConfig } from '../../src/server/config.ts';

describe('settings', () => {
  test('have the agreed timings by default, and lead to the simulated providers', () => {
    const { timings, pushTimeoutMs, smsUrl, emailUrl } = readConfig({});
    assert.deepEqual(timings, { firstWaitMs: 5_000, maxWaitMs: 60_000, overdueAfterMs: 600_000 });
    assert.equal(pushTimeoutMs, 3_000);
    assert.equal(smsUrl, 'http://localhost:4000/sms');
    assert.equal(emailUrl, 'http://localhost:4000/emails');
  });

  test('can be changed through environment variables', () => {
    const urls = { SMS_URL: 'http://sms.test/send', EMAIL_URL: 'http://email.test/send' };
    const config = readConfig({ PORT: '8080', FIRST_WAIT_MS: '10000', ...urls });
    assert.equal(config.port, 8080);
    assert.equal(config.timings.firstWaitMs, 10_000);
    assert.equal(config.smsUrl, 'http://sms.test/send');
    assert.equal(config.emailUrl, 'http://email.test/send');
  });

  test('are refused by name when they make no sense', () => {
    for (const value of ['', 'soon', '-1', '0', '1.5']) {
      assert.throws(() => readConfig({ MAX_WAIT_MS: value }), /MAX_WAIT_MS/, JSON.stringify(value));
    }
    for (const value of ['provider', 'localhost:4000/sms', 'ftp://provider.test/']) {
      assert.throws(() => readConfig({ SMS_URL: value }), /SMS_URL/, value);
      assert.throws(() => readConfig({ EMAIL_URL: value }), /EMAIL_URL/, value);
    }
    const isSafeToPrint = ({ message }: Error) => message.includes('SMS_URL') && !message.includes('secret');
    assert.throws(() => readConfig({ SMS_URL: 'https://user:secret@provider.test/' }), isSafeToPrint);
  });

  test('are refused when two attempts at the same delivery could overlap', () => {
    // The shortest wait is 20% less than 5 seconds.
    assert.throws(() => readConfig({ PUSH_TIMEOUT_MS: '4000' }), /PUSH_TIMEOUT_MS/);
    assert.throws(() => readConfig({ MAX_WAIT_MS: '3000' }), /PUSH_TIMEOUT_MS/);
    assert.doesNotThrow(() => readConfig({ PUSH_TIMEOUT_MS: '3999' }));
  });
});
