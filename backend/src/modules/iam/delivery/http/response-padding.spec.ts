import { describe, expect, it } from 'vitest';
import { ResponsePadding } from './response-padding.js';

const connected = new AbortController().signal;
const timed = async (work: () => Promise<void>) => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};

describe('ResponsePadding', () => {
  it('waits until the floor, however quickly the work ends', async () => {
    const padding = new ResponsePadding({
      floorMs: 60,
      jitterMs: 0,
      maxActive: 1,
      busyCode: 'busy',
    });
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 30));
    for (const work of [async () => undefined, pause]) {
      const elapsed = await timed(() => padding.run(work, connected));
      expect(elapsed).toBeGreaterThanOrEqual(59);
      expect(elapsed).toBeLessThan(200);
    }
  });

  it('rejects work beyond its capacity and frees it afterwards', async () => {
    const padding = new ResponsePadding({
      floorMs: 30,
      jitterMs: 0,
      maxActive: 1,
      busyCode: 'busy',
    });
    const first = padding.run(async () => undefined, connected);
    await expect(padding.run(async () => undefined, connected)).rejects.toMatchObject({
      code: 'busy',
    });
    await first;
    await padding.run(async () => undefined, connected);
    await expect(padding.run(() => Promise.reject(new Error('x')), connected)).rejects.toThrow('x');
    await padding.run(async () => undefined, connected);
  });

  it('stops waiting when the client disconnects, after finishing the work', async () => {
    const padding = new ResponsePadding({
      floorMs: 5_000,
      jitterMs: 0,
      maxActive: 1,
      busyCode: 'busy',
    });
    const client = new AbortController();
    let finished = false;
    const elapsed = await timed(() =>
      padding.run(async () => {
        client.abort();
        await Promise.resolve();
        finished = true;
      }, client.signal),
    );
    expect(finished).toBe(true);
    expect(elapsed).toBeLessThan(1_000);
  });
});
