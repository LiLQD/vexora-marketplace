import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PasswordHasher } from '../domain/password.js';
import type { SessionRepository } from '../domain/session.js';
import { newToken, tokenDigest } from '../domain/token.js';
import type { UserRepository } from '../domain/user.js';
import { AuthenticateSession } from './authenticate-session.js';
import { LogIn } from './log-in.js';
import { LogOut } from './log-out.js';

const user = {
  id: 'id',
  email: 'buyer@example.com',
  displayName: null,
  roles: [],
  status: 'active',
  createdAt: new Date(),
};
const findByEmail = vi.fn<UserRepository['findByEmail']>();
const verify = vi.fn<PasswordHasher['verify']>();
const create = vi.fn<SessionRepository['create']>();
const findUser = vi.fn<SessionRepository['findUser']>();
const remove = vi.fn<SessionRepository['remove']>();
const sessions = { create, findUser, remove };
const { signal } = new AbortController();

beforeEach(() => {
  findByEmail.mockReset().mockResolvedValue({ user, passwordHash: 'encoded-hash' });
  verify.mockReset().mockResolvedValue(true);
  create.mockReset().mockResolvedValue(true);
  findUser.mockReset().mockResolvedValue(user);
  remove.mockReset().mockResolvedValue();
});

describe('LogIn', () => {
  const users = { create: vi.fn(), findByEmail, findById: vi.fn() };
  const logIn = new LogIn(users, { hash: vi.fn(), verify }, sessions);
  const execute = (email = user.email, previousSecret = '') =>
    logIn.execute(
      { email, password: 'the password', userAgent: 'Browser', previousSecret },
      signal,
    );

  it('returns a new secret and stores only its digest', async () => {
    const first = await execute();
    expect(first.user).toBe(user);
    expect(verify).toHaveBeenCalledExactlyOnceWith('the password', 'encoded-hash');
    const digest = tokenDigest(first.secret);
    expect(create).toHaveBeenCalledExactlyOnceWith(
      {
        userId: user.id,
        digest,
        checkedEmail: user.email,
        checkedHash: 'encoded-hash',
        userAgent: 'Browser',
        replaced: undefined,
      },
      signal,
    );
    expect((await execute()).secret).not.toBe(first.secret);
  });

  it('replaces the session whose secret the client already had', async () => {
    const { token, digest } = newToken();
    const { secret } = await execute(user.email, token);
    expect(create.mock.calls[0]![0]).toMatchObject({
      digest: tokenDigest(secret),
      replaced: digest,
    });
  });

  it.each<[string, string, () => unknown, string | undefined]>([
    ['a wrong password', user.email, () => verify.mockResolvedValue(false), 'encoded-hash'],
    ['an unknown email', user.email, () => findByEmail.mockResolvedValue(undefined), undefined],
    [
      'an unverified account',
      user.email,
      () => findByEmail.mockResolvedValue({ user, passwordHash: null }),
      undefined,
    ],
    ['an impossible email', 'a\0@example.com', () => undefined, undefined],
  ])('refuses %s after one password check', async (_name, email, arrange, checked) => {
    verify.mockImplementation(async (_password, encoded) => encoded !== undefined);
    arrange();
    await expect(execute(email)).rejects.toMatchObject({
      kind: 'unauthenticated',
      code: 'invalid_credentials',
    });
    expect(verify).toHaveBeenCalledExactlyOnceWith('the password', checked);
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['suspended', 'deactivated'])(
    'explains a %s account to its owner only',
    async (status) => {
      findByEmail.mockResolvedValue({ user: { ...user, status }, passwordHash: 'encoded-hash' });
      await expect(execute()).rejects.toMatchObject({
        kind: 'forbidden',
        code: `account_${status}`,
      });
      verify.mockResolvedValue(false);
      await expect(execute()).rejects.toMatchObject({ code: 'invalid_credentials' });
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('refuses an account whose status, email, or password changed meanwhile', async () => {
    create.mockResolvedValue(false);
    await expect(execute()).rejects.toMatchObject({ code: 'invalid_credentials' });
  });
});

describe('AuthenticateSession', () => {
  const authenticate = new AuthenticateSession(sessions);

  it('finds the owner by digest', async () => {
    const { token, digest } = newToken();
    await expect(authenticate.execute(token, signal)).resolves.toBe(user);
    expect(findUser).toHaveBeenCalledExactlyOnceWith(digest, signal);
  });

  it('refuses missing, malformed, and unknown secrets alike', async () => {
    const refused = { kind: 'unauthenticated', code: 'unauthenticated' };
    for (const secret of ['', 'invalid']) {
      await expect(authenticate.execute(secret, signal)).rejects.toMatchObject(refused);
    }
    expect(findUser).not.toHaveBeenCalled();
    findUser.mockResolvedValue(undefined);
    await expect(authenticate.execute(newToken().token, signal)).rejects.toMatchObject(refused);
  });
});

describe('LogOut', () => {
  it('removes the session, and accepts having none', async () => {
    const logOut = new LogOut(sessions);
    const { token, digest } = newToken();
    await logOut.execute(token, signal);
    await logOut.execute('', signal);
    expect(remove).toHaveBeenCalledExactlyOnceWith(digest, signal);
  });
});
