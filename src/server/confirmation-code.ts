import { randomInt } from 'node:crypto';

/** Lowercase letters and digits, minus the ones people mix up: 0 and o, 1 and l and i. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const LENGTH = 5;
const WELL_FORMED = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

/**
 * Draws a random code that is not in `used`, or returns undefined if every code is.
 * The caller must claim the code before anything else can draw, or two bookings could get the same one.
 */
export function drawUnusedCode(used: Readonly<Record<string, unknown>>, alphabet = ALPHABET): string | undefined {
  if (Object.keys(used).length >= alphabet.length ** LENGTH) return undefined;

  let code: string;
  do {
    // A code unlocks a booking, so it has to be unpredictable: no Math.random().
    code = Array.from({ length: LENGTH }, () => alphabet[randomInt(alphabet.length)]).join('');
  } while (Object.hasOwn(used, code));
  return code;
}

/** Turns what someone typed into a code, or returns undefined if it cannot be one. */
export function normalizeCode(input: string): string | undefined {
  const code = input.toLowerCase();
  return WELL_FORMED.test(code) ? code : undefined;
}
