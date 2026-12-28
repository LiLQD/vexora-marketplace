import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from '../../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../../domain/password.js';

const MEMORY_KIB = 19_456;
const PASSES = 2;
const LANES = 1;
const MAX_CONCURRENT = 2;

// Only hashes made with the parameters above: a 16-byte salt and a 32-byte key.
const PREFIX = `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${LANES}$`;
const ENCODED = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]{22})\$[A-Za-z0-9+/]{43}$/;
// Checked when there is no account, so that takes as long as a wrong password.
const NO_HASH = `${PREFIX}${'A'.repeat(22)}$${'A'.repeat(43)}`;

const deriveKey = promisify(argon2);

/** Encodes an Argon2id hash in PHC format, so parameters can change later. */
export async function encodeHash(password: string, salt: Buffer): Promise<string> {
  const key = await deriveKey('argon2id', {
    message: password,
    nonce: salt,
    memory: MEMORY_KIB,
    passes: PASSES,
    parallelism: LANES,
    tagLength: 32,
  });
  const base64 = (bytes: Buffer) => bytes.toString('base64').replaceAll('=', '');
  return `${PREFIX}${base64(salt)}$${base64(key)}`;
}

/** Bounds expensive hashing per process and rejects overload instead of queueing. */
export class Argon2PasswordHasher implements PasswordHasher {
  private active = 0;

  async hash(password: string): Promise<string> {
    return this.bounded('verification_busy', 'Verification is busy; retry later', () =>
      encodeHash(password, randomBytes(16)),
    );
  }

  async verify(password: string, encoded: string | undefined): Promise<boolean> {
    return this.bounded('login_busy', 'Login is busy; retry later', async () => {
      const salt = ENCODED.exec(encoded ?? NO_HASH)?.[1];
      // Other parameters could demand any amount of memory, so they are not computed.
      if (salt === undefined) throw new Error('unsupported password hash');
      const actual = Buffer.from(await encodeHash(password, Buffer.from(salt, 'base64')));
      const expected = Buffer.from(encoded ?? NO_HASH);
      return timingSafeEqual(actual, expected) && encoded !== undefined;
    });
  }

  private async bounded<T>(code: string, message: string, work: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENT) throw new AppError('unavailable', code, message);
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
    }
  }
}
