import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { drawUnusedCode, normalizeCode } from '../../src/server/confirmation-code.ts';

describe('confirmation code', () => {
  test('has five letters and digits, without look-alikes such as 0/o and 1/l/i', () => {
    for (let i = 0; i < 1_000; i++) {
      assert.match(drawUnusedCode({})!, /^[abcdefghjkmnpqrstuvwxyz23456789]{5}$/);
    }
  });

  test('uses all 31 characters in every position', () => {
    const seen = Array.from({ length: 5 }, () => new Set<string>());
    for (let i = 0; i < 5_000; i++) {
      [...drawUnusedCode({})!].forEach((character, position) => seen[position]!.add(character));
    }
    assert.deepEqual(seen.map((characters) => characters.size), [31, 31, 31, 31, 31]);
  });

  test('is never one that is already in use, even when almost all are', () => {
    const used: Record<string, true> = {};
    for (let i = 0; i < 32; i++) {
      const code = drawUnusedCode(used, 'ab'); // two letters make 2^5 = 32 codes
      assert.ok(code && !(code in used));
      used[code] = true;
    }
    assert.equal(drawUnusedCode(used, 'ab'), undefined);
  });

  test('can be typed in upper or lower case', () => {
    assert.equal(normalizeCode('a2b34'), 'a2b34');
    assert.equal(normalizeCode('A2B34'), 'a2b34');
  });

  test('is recognised only when complete and well formed', () => {
    for (const malformed of ['', 'a2b3', 'a2b345', 'a2b3!', 'a2b3 ', 'a2b30', 'a2b3l', 'a2b3é']) {
      assert.equal(normalizeCode(malformed), undefined, JSON.stringify(malformed));
    }
  });
});
