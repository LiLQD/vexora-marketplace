import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { rejectCrossOrigin } from './cross-origin.js';

const check = (headers: Record<string, string>) => () =>
  rejectCrossOrigin({
    headers: { host: 'api.example.com', ...headers },
  } as unknown as IncomingMessage);

describe('rejectCrossOrigin', () => {
  it.each([
    [{}],
    [{ 'sec-fetch-site': 'same-origin' }],
    [{ 'sec-fetch-site': 'none' }],
    [{ origin: 'https://api.example.com' }],
    // A proxy may change Host, so the browser's own verdict comes first.
    [{ 'sec-fetch-site': 'same-origin', origin: 'https://shop.example.com' }],
  ])('allows %j', (headers) => expect(check(headers)).not.toThrow());

  it.each([
    [{ 'sec-fetch-site': 'cross-site' }],
    [{ 'sec-fetch-site': 'same-site' }],
    [{ 'sec-fetch-site': '' }],
    [{ 'sec-fetch-site': 'cross-site', origin: 'https://api.example.com' }],
    [{ origin: 'https://evil.example' }],
    [{ origin: 'https://api.example.com:8443' }],
    [{ origin: 'null' }],
  ])('refuses %j', (headers) => {
    expect(check(headers)).toThrow(expect.objectContaining({ code: 'cross_origin_request' }));
  });
});
