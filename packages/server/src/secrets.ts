import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encrypts datasource secrets at rest with AES-256-GCM. Each value records the id of the key that
 * sealed it, so keys can be rotated: add a new key first, re-encrypt, then drop the old one.
 * The context (e.g. datasource id and field) is authenticated, so a value can't be moved to another row.
 */
export interface SecretKeyring {
  /** Id of the key new values are sealed with. */
  readonly currentKeyId: string;
  encrypt(plaintext: string, context: string): string;
  decrypt(sealed: string, context: string): string;
  /** Id of the key a sealed value was made with. */
  keyId(sealed: string): string;
}

export class SecretError extends Error {
  override name = 'SecretError';
}

const PREFIX = 'tsk1';
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Keys as `id:base64key` pairs separated by commas, the current key first,
 * e.g. the TESSERA_SECRET_KEYS env var "k2:...,k1:...". Each key is 32 random bytes (see generateSecretKey).
 */
export function createKeyring(keys: string | Array<{ id: string; key: string }>): SecretKeyring {
  const list = typeof keys === 'string'
    ? keys.split(',').map((s) => s.trim()).filter(Boolean).map((pair) => {
        const at = pair.indexOf(':');
        return { id: pair.slice(0, at), key: pair.slice(at + 1) };
      })
    : keys;
  if (list.length === 0) throw new SecretError('Keyring needs at least one key');
  const byId = new Map<string, Buffer>();
  for (const { id, key } of list) {
    if (!KEY_ID.test(id)) throw new SecretError(`Key id "${id}" must be 1-32 letters, digits, _ or -`);
    if (byId.has(id)) throw new SecretError(`Key id "${id}" appears twice`);
    const bytes = Buffer.from(key, 'base64');
    if (bytes.length !== 32) throw new SecretError(`Key "${id}" must be 32 bytes, base64-encoded`);
    byId.set(id, bytes);
  }
  const currentKeyId = list[0]!.id;

  const parse = (sealed: string) => {
    const parts = sealed.split(':');
    if (parts.length !== 5 || parts[0] !== PREFIX) throw new SecretError('Not a sealed secret');
    const [, id, iv, tag, ct] = parts as [string, string, string, string, string];
    return { id, iv: Buffer.from(iv, 'base64url'), tag: Buffer.from(tag, 'base64url'), ct: Buffer.from(ct, 'base64url') };
  };

  return {
    currentKeyId,
    encrypt(plaintext, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', byId.get(currentKeyId)!, iv);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [PREFIX, currentKeyId, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':');
    },
    decrypt(sealed, context) {
      const { id, iv, tag, ct } = parse(sealed);
      const key = byId.get(id);
      if (!key) throw new SecretError(`Secret was sealed with key "${id}", which is not in the keyring`);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(context, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
      } catch {
        throw new SecretError(`Secret could not be decrypted with key "${id}"`);
      }
    },
    keyId: (sealed) => parse(sealed).id,
  };
}

/** A new random 32-byte key, base64-encoded. */
export function generateSecretKey(): string {
  return randomBytes(32).toString('base64');
}
