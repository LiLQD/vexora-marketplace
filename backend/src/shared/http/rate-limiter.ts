import { AppError } from '../errors/app-error.js';

export const MAX_TRACKED_KEYS = 10_000;

/** Allows a number of attempts per key in fixed windows, within this process. */
export class RateLimiter {
  // Ordered by window start, oldest first: a renewed key is inserted again.
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  get size(): number {
    return this.windows.size;
  }

  allow(key: string, now = performance.now()): boolean {
    const current = this.windows.get(key);
    if (current && now - current.start < this.windowMs) {
      if (current.count >= this.limit) return false;
      current.count++;
      return true;
    }
    if (current) {
      this.windows.delete(key);
    } else if (this.windows.size >= MAX_TRACKED_KEYS) {
      // Evict the oldest rather than reject new keys: otherwise anyone able to
      // fill the table could lock out every untracked client.
      const [oldest] = this.windows.keys();
      this.windows.delete(oldest!);
    }
    this.windows.set(key, { start: now, count: 1 });
    return true;
  }

  /** Counts an attempt, and throws when the key has none left. */
  enforce(key: string, message: string): void {
    if (!this.allow(key)) throw new AppError('throttled', 'rate_limited', message);
  }

  /** Gives back one attempt that should not have counted. */
  undo(key: string): void {
    const current = this.windows.get(key);
    if (current && current.count > 0) current.count--;
  }

  /** Forgets earlier attempts. */
  reset(key: string): void {
    this.windows.delete(key);
  }
}
