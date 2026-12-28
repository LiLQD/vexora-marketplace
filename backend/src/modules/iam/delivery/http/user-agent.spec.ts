import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { readUserAgent } from './user-agent.js';

describe('readUserAgent', () => {
  it.each([
    ['a missing header', undefined, null],
    ['an empty header', '', null],
    ['only spaces and control characters', ' \t\u0085 ', null],
    ['a browser', 'Mozilla/5.0 (X11; Linux x86_64)', 'Mozilla/5.0 (X11; Linux x86_64)'],
    ['control characters', 'a\tb\u009bc', 'a b c'],
    ['255 characters', 'x'.repeat(255), 'x'.repeat(255)],
    ['a longer text', 'x'.repeat(300), 'x'.repeat(255)],
  ])('reads %s', (_name, header, expected) => {
    const request = { headers: { 'user-agent': header } } as unknown as IncomingMessage;
    expect(readUserAgent(request)).toBe(expected);
  });
});
