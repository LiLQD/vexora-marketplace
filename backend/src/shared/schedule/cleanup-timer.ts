import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';

const INTERVAL_MS = 30_000;

/** Finishes one batch of work, and reports how much of each kind it did. */
export type Cleanup = {
  run(stop: AbortSignal): Promise<{ failures: unknown[]; more: boolean } & Record<string, unknown>>;
};

/** Runs a cleanup in every API process, never twice at once in the same one. */
export class CleanupTimer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly cleanup: Cleanup,
    private readonly logger: Pick<PinoLogger, 'info' | 'warn'>,
    /** What it cleans up, such as "Order". */
    private readonly subject: string,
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
        const { failures, more: isMore, ...counts } = await this.cleanup.run(this.stop.signal);
        more = isMore;
        if (Object.values(counts).some((count) => count !== 0)) {
          this.logger.info(counts, `${this.subject}s cleaned up`);
        }
        for (const error of failures)
          this.logger.warn({ error }, `${this.subject} cleanup failed for one item`);
      }
    } catch (error) {
      if (!this.stop.signal.aborted) this.logger.warn({ error }, `${this.subject} cleanup failed`);
    }
  }
}
