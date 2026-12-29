/** Works through one batch of a cleanup. */
export class Batch {
  readonly failures: unknown[] = [];

  constructor(private readonly stop: AbortSignal) {}

  /** A time limit for one step, which also ends when the process stops. */
  soon(): AbortSignal {
    return AbortSignal.any([this.stop, AbortSignal.timeout(5_000)]);
  }

  /**
   * Handles items one after another. One that fails does not keep the others waiting.
   * Returns how many were done; `work` returns false for one that needed nothing.
   */
  async each<T>(
    items: readonly T[],
    work: (item: T, signal: AbortSignal) => Promise<boolean | void>,
  ): Promise<number> {
    let done = 0;
    for (const item of items) {
      if (this.stop.aborted) break;
      try {
        if ((await work(item, this.soon())) !== false) done++;
      } catch (error) {
        // Stopping is not a failure.
        if (!this.stop.aborted) this.failures.push(error);
      }
    }
    return done;
  }
}
