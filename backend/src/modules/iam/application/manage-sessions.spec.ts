import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionListRepository } from '../domain/session-list.js';
import { newToken } from '../domain/token.js';
import { ManageSessions } from './manage-sessions.js';

const ID = '3f1c9c1e-5d0f-4c57-9b1c-0a7d6a1f2b3c';
const list = vi.fn<SessionListRepository['list']>();
const removeOne = vi.fn<SessionListRepository['removeOne']>();
const removeOthers = vi.fn<SessionListRepository['removeOthers']>();
const manage = new ManageSessions({ list, removeOne, removeOthers });
const { token, digest } = newToken();
const { signal } = new AbortController();
const ended = { kind: 'unauthenticated', code: 'unauthenticated' };

beforeEach(() => {
  list.mockReset().mockResolvedValue([]);
  removeOne.mockReset().mockResolvedValue('removed');
  removeOthers.mockReset().mockResolvedValue(true);
});

describe('ManageSessions', () => {
  it('identifies the current session by its digest', async () => {
    await expect(manage.list('user', token, signal)).resolves.toEqual([]);
    expect(list).toHaveBeenCalledExactlyOnceWith('user', digest, signal);
    await manage.endOthers('user', token, signal);
    expect(removeOthers).toHaveBeenCalledExactlyOnceWith('user', digest, signal);
  });

  it('says whether the current session was the one that ended', async () => {
    await expect(manage.end('user', token, ID, signal)).resolves.toBe(false);
    expect(removeOne).toHaveBeenCalledExactlyOnceWith('user', digest, ID, signal);
    removeOne.mockResolvedValue('removed_current');
    await expect(manage.end('user', token, ID, signal)).resolves.toBe(true);
  });

  it('answers alike for malformed and unknown IDs', async () => {
    const missing = { kind: 'not_found', code: 'session_not_found' };
    for (const id of ['', 'x', `${ID}0`, ` ${ID}`, `{${ID}}`, ID.replaceAll('-', '')]) {
      await expect(manage.end('user', token, id, signal)).rejects.toMatchObject(missing);
    }
    expect(removeOne).not.toHaveBeenCalled();
    removeOne.mockResolvedValue('not_found');
    await expect(manage.end('user', token, ID, signal)).rejects.toMatchObject(missing);
  });

  it('asks for a login when the current session ended meanwhile', async () => {
    removeOne.mockResolvedValue('session_ended');
    await expect(manage.end('user', token, ID, signal)).rejects.toMatchObject(ended);
    removeOthers.mockResolvedValue(false);
    await expect(manage.endOthers('user', token, signal)).rejects.toMatchObject(ended);
    await expect(manage.list('user', 'invalid', signal)).rejects.toMatchObject(ended);
  });
});
