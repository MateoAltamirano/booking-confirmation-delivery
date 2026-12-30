import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { maskContact } from '../../src/server/contact.ts';

describe('masked contact', () => {
  test('keeps the first letter and the domain', () => {
    assert.equal(maskContact('ana@example.com'), 'a***@example.com');
  });

  test('does not reveal how long the name is', () => {
    assert.equal(maskContact('a@example.com'), 'a***@example.com');
    assert.equal(maskContact('anastasia.romero@example.com'), 'a***@example.com');
  });

  test('hides everything before the last @', () => {
    assert.equal(maskContact('"ana@home"@example.com'), '"***@example.com');
  });
});
