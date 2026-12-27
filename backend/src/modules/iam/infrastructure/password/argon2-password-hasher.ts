import { argon2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from '../../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../../domain/user.js';
import { COMMON_PASSWORDS } from './common-passwords.js';

const MEMORY_KIB = 19_456;
const PASSES = 2;
const LANES = 1;
const MAX_CONCURRENT = 2;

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
  return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${LANES}$${base64(salt)}$${base64(key)}`;
}

/** Bounds expensive hashing per process and rejects overload instead of queueing. */
export class Argon2PasswordHasher implements PasswordHasher {
  private active = 0;

  async hash(password: string): Promise<string> {
    if (COMMON_PASSWORDS.has(password.toLowerCase())) {
      throw new AppError('validation', 'validation_failed', 'Invalid registration fields', {
        fields: { password: 'choose a less common password' },
      });
    }
    if (this.active >= MAX_CONCURRENT) {
      const message = 'Registration is busy; retry later';
      throw new AppError('unavailable', 'registration_busy', message);
    }
    this.active++;
    try {
      return await encodeHash(password, randomBytes(16));
    } finally {
      this.active--;
    }
  }
}
