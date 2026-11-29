import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const scryptAsync = (password: string, salt: Buffer, keylen: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))));

// scrypt with N = 2^15, r = 8: about 32 MB and ~50 ms per hash.
const LOG_N = 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const maxmem = (cost: number, r: number) => 256 * cost * r;

export const PASSWORD_MIN = 10;
/** Longer inputs are refused before hashing, so a huge body can't tie up the hash. */
export const PASSWORD_MAX = 256;

export function passwordProblem(password: unknown): string | undefined {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  return undefined;
}

/** "scrypt:<logN>:<r>:<p>:<salt>:<hash>", base64. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEYLEN, { N: 2 ** LOG_N, r: R, p: P, maxmem: maxmem(2 ** LOG_N, R) });
  return ['scrypt', LOG_N, R, P, salt.toString('base64'), key.toString('base64')].join(':');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, logN, r, p, salt, hash] = stored.split(':');
  if (alg !== 'scrypt' || !salt || !hash || password.length > PASSWORD_MAX) return false;
  const expected = Buffer.from(hash, 'base64');
  const cost = 2 ** Number(logN);
  const key = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, {
    N: cost, r: Number(r), p: Number(p), maxmem: maxmem(cost, Number(r)),
  });
  return timingSafeEqual(key, expected);
}

/** Checked when the email is unknown, so a missing account takes as long as a wrong password. */
let dummy: Promise<string> | undefined;
export const dummyHash = () => (dummy ??= hashPassword(randomBytes(16).toString('hex')));
