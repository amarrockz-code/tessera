import { describe, expect, it } from 'vitest';
import { createKeyring, generateSecretKey, SecretError } from './secrets.js';

const k1 = generateSecretKey();
const k2 = generateSecretKey();

describe('secret keyring', () => {
  it('round-trips and never stores the plaintext', () => {
    const ring = createKeyring(`k1:${k1}`);
    const sealed = ring.encrypt('hunter2', 'datasource:pg:password');
    expect(sealed).not.toContain('hunter2');
    expect(sealed.startsWith('tsk1:k1:')).toBe(true);
    expect(ring.decrypt(sealed, 'datasource:pg:password')).toBe('hunter2');
  });

  it('uses a fresh IV every time', () => {
    const ring = createKeyring(`k1:${k1}`);
    expect(ring.encrypt('x', 'c')).not.toBe(ring.encrypt('x', 'c'));
  });

  it('refuses a value moved to another datasource or field', () => {
    const ring = createKeyring(`k1:${k1}`);
    const sealed = ring.encrypt('hunter2', 'datasource:pg:password');
    expect(() => ring.decrypt(sealed, 'datasource:other:password')).toThrow(SecretError);
    expect(() => ring.decrypt(sealed, 'datasource:pg:token')).toThrow(SecretError);
  });

  it('detects tampering', () => {
    const ring = createKeyring(`k1:${k1}`);
    const parts = ring.encrypt('hunter2', 'c').split(':');
    parts[4] = Buffer.from('hunter3').toString('base64url');
    expect(() => ring.decrypt(parts.join(':'), 'c')).toThrow(SecretError);
  });

  it('rotates: the first key seals, older keys still open', () => {
    const old = createKeyring(`k1:${k1}`).encrypt('hunter2', 'c');
    const ring = createKeyring(`k2:${k2}, k1:${k1}`);
    expect(ring.currentKeyId).toBe('k2');
    expect(ring.keyId(old)).toBe('k1');
    expect(ring.decrypt(old, 'c')).toBe('hunter2');
    expect(ring.keyId(ring.encrypt('hunter2', 'c'))).toBe('k2');
  });

  it('names a missing key without exposing anything else', () => {
    const sealed = createKeyring(`k1:${k1}`).encrypt('hunter2', 'c');
    expect(() => createKeyring(`k2:${k2}`).decrypt(sealed, 'c')).toThrow('key "k1", which is not in the keyring');
  });

  it('rejects bad keys', () => {
    expect(() => createKeyring('')).toThrow(SecretError);
    expect(() => createKeyring('k1:c2hvcnQ=')).toThrow('32 bytes');
    expect(() => createKeyring(`bad id:${k1}`)).toThrow('Key id');
    expect(() => createKeyring(`k1:${k1},k1:${k2}`)).toThrow('twice');
    expect(() => createKeyring(`k1:${k1}`).decrypt('plain', 'c')).toThrow('Not a sealed secret');
  });
});
