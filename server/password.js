import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const OPTIONS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 32;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, KEY_LENGTH, OPTIONS);
  return ['scrypt', OPTIONS.N, OPTIONS.r, OPTIONS.p, salt.toString('hex'), key.toString('hex')].join('$');
}

export async function verifyPassword(password, stored) {
  const [, N, r, p, salt, hash] = stored.split('$');
  const expected = Buffer.from(hash, 'hex');
  const key = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'hex'), expected.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: OPTIONS.maxmem,
  });
  return timingSafeEqual(key, expected);
}
