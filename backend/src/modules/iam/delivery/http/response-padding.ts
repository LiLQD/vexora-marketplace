import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppError } from '../../../../shared/errors/app-error.js';

type Options = { floorMs: number; jitterMs: number; maxActive: number; busyCode: string };

/**
 * Makes every admitted request take about the same time, so timing does not
 * reveal whether an account exists. Bounds how many can wait at once.
 */
export class ResponsePadding {
  private active = 0;

  constructor(private readonly options: Options) {}

  /** Stops waiting, but not working, when the client disconnects. */
  async run(work: () => Promise<void>, disconnected: AbortSignal): Promise<void> {
    if (this.active >= this.options.maxActive) {
      const message = 'Too many requests are in progress; retry later';
      throw new AppError('unavailable', this.options.busyCode, message);
    }
    this.active++;
    try {
      // Chosen before the work starts, independently of its outcome.
      const jitterMs = randomInt(this.options.jitterMs * 1000 + 1) / 1000;
      const end = performance.now() + this.options.floorMs + jitterMs;
      await work();
      const remaining = Math.max(0, Math.ceil(end - performance.now()));
      await sleep(remaining, undefined, { signal: disconnected }).catch(() => undefined);
    } finally {
      this.active--;
    }
  }
}
