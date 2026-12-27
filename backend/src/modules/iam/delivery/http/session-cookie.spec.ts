import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { readSessionCookie } from './session-cookie.js';

describe('readSessionCookie', () => {
  it.each([
    [undefined, ''],
    ['', ''],
    ['__Host-session=secret', 'secret'],
    ['theme=dark; __Host-session=secret; other=1', 'secret'],
    ['theme=dark;__Host-session=secret', 'secret'],
    ['session=planted; x__Host-session=planted', ''],
    ['__Host-session', ''],
  ])('reads %j as %j', (cookie, secret) => {
    expect(readSessionCookie({ headers: { cookie } } as IncomingMessage)).toBe(secret);
  });
});
