import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import type { CleanUpOrders } from '../../application/clean-up-orders.js';

const INTERVAL_MS = 30_000;

/** Runs the cleanup in every API process, never twice at once in the same one. */
export class OrderCleanupTimer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly cleanup: Pick<CleanUpOrders, 'run'>,
    private readonly logger: Pick<PinoLogger, 'info' | 'warn'>,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  /** Waits for the current order, before the database closes. */
  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(): void {
    if (this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.running = this.tick().then(() => this.schedule());
    }, INTERVAL_MS);
  }

  private async tick(): Promise<void> {
    try {
      let more = true;
      while (more && !this.stop.signal.aborted) {
        const { failures, ...result } = await this.cleanup.run(this.stop.signal);
        const { expired, removed, released } = result;
        more = result.more;
        if (expired + removed + released > 0) {
          this.logger.info({ expired, removed, released }, 'Orders cleaned up');
        }
        for (const error of failures)
          this.logger.warn({ error }, 'Order cleanup failed for one order');
      }
    } catch (error) {
      if (!this.stop.signal.aborted) this.logger.warn({ error }, 'Order cleanup failed');
    }
  }
}
