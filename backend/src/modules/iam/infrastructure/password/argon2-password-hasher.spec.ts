import { describe, expect, it } from 'vitest';
import { Argon2PasswordHasher, encodeHash } from './argon2-password-hasher.js';

const PASSWORD = 'a unique long passphrase';
const FORMAT = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]{22})\$[A-Za-z0-9+/]{43}$/;

describe('encodeHash', () => {
  // Expected keys come from golang.org/x/crypto/argon2, used by the original Go backend (tag go-final).
  it.each([
    [PASSWORD, 'EvYPbRwPSlWC6cC1y5RpI4e66KHYxNOlLji2vEClAcw'],
    ['  mật khẩu 🔑 dài  ', 'Wkmfz2yI6HMNHmIDPd7ILGdP9+eXP8dtInQosYeu6PE'],
  ])('matches the reference implementation for "%s"', async (password, key) => {
    expect(await encodeHash(password, Buffer.from('0123456789abcdef'))).toBe(
      `$argon2id$v=19$m=19456,t=2,p=1$MDEyMzQ1Njc4OWFiY2RlZg$${key}`,
    );
  });
});

describe('Argon2PasswordHasher', () => {
  it('uses a new salt and verifies against it', async () => {
    const hasher = new Argon2PasswordHasher();
    const hashes = await Promise.all([hasher.hash(PASSWORD), hasher.hash(PASSWORD)]);
    expect(hashes[0]).not.toBe(hashes[1]);
    for (const encoded of hashes) {
      const salt = Buffer.from(FORMAT.exec(encoded)![1]!, 'base64');
      expect(await encodeHash(PASSWORD, salt)).toBe(encoded);
      expect(await encodeHash(` ${PASSWORD}`, salt)).not.toBe(encoded);
    }
  });

  it('rejects a third simultaneous hash, then recovers', async () => {
    const hasher = new Argon2PasswordHasher();
    const running = [hasher.hash(PASSWORD), hasher.hash(PASSWORD)];
    await expect(hasher.hash(PASSWORD)).rejects.toMatchObject({ code: 'registration_busy' });
    await Promise.all(running);
    await expect(hasher.hash(PASSWORD)).resolves.toMatch(FORMAT);
  });

  it.each(['passwordpassword', 'PasswordPassword'])(
    'rejects common password %s',
    async (password) => {
      await expect(new Argon2PasswordHasher().hash(password)).rejects.toMatchObject({
        kind: 'validation',
        fields: { password: 'choose a less common password' },
      });
    },
  );
});
