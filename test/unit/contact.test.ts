import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { channelOf, maskContact } from '../../src/server/contact.ts';

describe('channel of a contact', () => {
  test('is email for an email address and SMS for a phone number', () => {
    assert.equal(channelOf('ana@example.com'), 'email');
    assert.equal(channelOf('+59171234567'), 'sms');
  });

  test('is email even for an address that starts like a phone number', () => {
    assert.equal(channelOf('+59171234567@example.com'), 'email');
  });
});

describe('masked contact', () => {
  test('keeps the first letter and the domain of an email address', () => {
    assert.equal(maskContact('ana@example.com'), 'a***@example.com');
  });

  test('does not reveal how long the name is', () => {
    assert.equal(maskContact('a@example.com'), 'a***@example.com');
    assert.equal(maskContact('anastasia.romero@example.com'), 'a***@example.com');
  });

  test('hides everything before the last @', () => {
    assert.equal(maskContact('"ana@home"@example.com'), '"***@example.com');
  });

  test('keeps only the last two digits of a phone number', () => {
    assert.equal(maskContact('+59171234567'), '***67');
  });
});
