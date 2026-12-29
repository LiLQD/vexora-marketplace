import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CleanUpOrders, CleanupResult } from '../../application/clean-up-orders.js';
import { OrderCleanupTimer } from './order-cleanup.timer.js';

const none = { expired: 0, removed: 0, released: 0, shipped: 0, completed: 0 };
const nothing: CleanupResult = { ...none, failures: [], more: false };
const run = vi.fn<CleanUpOrders['run']>();
const logger = { info: vi.fn(), warn: vi.fn() };
let timer: OrderCleanupTimer;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  run.mockResolvedValue(nothing);
  timer = new OrderCleanupTimer({ run }, logger);
  timer.onApplicationBootstrap();
});
afterEach(async () => {
  await timer.onModuleDestroy();
  vi.useRealTimers();
});

it('runs every 30 seconds, and stays silent when there is nothing to do', async () => {
  await vi.advanceTimersByTimeAsync(29_999);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_001);
  expect(run).toHaveBeenCalledTimes(3);
  expect(logger.info).not.toHaveBeenCalled();
});

it('takes the next batch at once, and reports what happened', async () => {
  const error = new Error('x');
  run.mockResolvedValueOnce({ ...nothing, expired: 100, more: true });
  run.mockResolvedValueOnce({ ...nothing, failures: [error] });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(run).toHaveBeenCalledTimes(2);
  const counts = { ...none, expired: 100 };
  expect(logger.info).toHaveBeenCalledExactlyOnceWith(counts, 'Orders cleaned up');
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith({ error }, expect.any(String));
});

it('keeps running after a failure', async () => {
  run.mockRejectedValueOnce(new Error('down'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(run).toHaveBeenCalledTimes(2);
  expect(logger.warn).toHaveBeenCalledOnce();
});

it('never runs twice at once, and shutdown waits for the current run', async () => {
  const current = Promise.withResolvers<CleanupResult>();
  run.mockReturnValueOnce(current.promise);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledOnce();
  const closed = vi.fn();
  const closing = timer.onModuleDestroy().then(closed);
  await vi.advanceTimersByTimeAsync(0);
  expect(run.mock.calls[0]![0].aborted).toBe(true);
  expect(closed).not.toHaveBeenCalled();
  current.resolve({ ...nothing, more: true });
  await closing;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledOnce();
});
