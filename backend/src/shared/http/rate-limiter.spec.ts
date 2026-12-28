import { describe, expect, it } from 'vitest';
import { MAX_TRACKED_KEYS, RateLimiter } from './rate-limiter.js';

describe('RateLimiter', () => {
  const exhaust = (limiter: RateLimiter, key: string, now: number) => {
    for (let i = 0; i < 5; i++) expect(limiter.allow(key, now)).toBe(true);
    expect(limiter.allow(key, now)).toBe(false);
  };

  it('limits each key within a fixed window', () => {
    const limiter = new RateLimiter(5, 1000);
    exhaust(limiter, 'a', 0);
    exhaust(limiter, 'b', 0);
    expect(limiter.allow('a', 999)).toBe(false);
    exhaust(limiter, 'a', 1000);
  });

  it('forgets a key that is reset', () => {
    const limiter = new RateLimiter(5, 1000);
    exhaust(limiter, 'a', 0);
    limiter.reset('a');
    exhaust(limiter, 'a', 0);
  });

  it('gives back only the attempts that are undone', () => {
    const limiter = new RateLimiter(5, 1000);
    limiter.undo('a'); // Unknown keys are ignored.
    exhaust(limiter, 'a', 0);
    limiter.undo('a');
    expect(limiter.allow('a', 999)).toBe(true);
    expect(limiter.allow('a', 999)).toBe(false);
  });

  it('evicts only the oldest window when full', () => {
    const limiter = new RateLimiter(5, 60_000);
    exhaust(limiter, 'oldest', 0);
    exhaust(limiter, 'renewed', 0);
    for (let i = 0; i < MAX_TRACKED_KEYS - 2; i++) limiter.allow(`peer-${i}`, 1000);
    exhaust(limiter, 'renewed', 60_000); // No longer among the oldest.
    limiter.allow('recent', 1000); // Evicts "oldest".
    exhaust(limiter, 'new', 60_000); // Evicts "peer-0".
    expect(limiter.size).toBe(MAX_TRACKED_KEYS);
    expect(limiter.allow('renewed', 60_000)).toBe(false);
    expect(limiter.allow('new', 60_000)).toBe(false);
    expect(limiter.allow('oldest', 1000)).toBe(true);
  });
});
