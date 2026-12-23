import crypto from 'node:crypto';

/** Constant-time comparison of two hex strings that never throws: anything that is not hex, or not the same length, is simply "not equal". A bad signature header must be refused with 401, never crash into a 500. */
export function hexEqual(given: string, expected: string): boolean {
  if (given.length !== expected.length || !/^[0-9a-f]+$/i.test(given) || !/^[0-9a-f]+$/i.test(expected)) return false;
  return crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
}
