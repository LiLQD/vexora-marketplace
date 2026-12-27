import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  CONFIRM,
  GENERIC,
  PASSWORD,
  REGISTER,
  REQUEST,
  api,
  assertCleanLogs,
  assertError,
  assertStage,
  register,
  stack,
  useStack,
} from '../support/suite.ts';

useStack();

// These tests stop shared services, so their order matters.
describe('failure and shutdown', () => {
  test('hides delivery failures and logs only their stage', async () => {
    await register('undelivered@example.com');
    await stack.stopMail();
    const headers = { 'X-Request-ID': 'delivery-failure' };
    const reply = await api.post(REQUEST, { email: 'undelivered@example.com' }, { headers });
    assert.equal(reply.status, 202);
    assert.deepEqual(reply.json, GENERIC);
    assertStage('delivery-failure', 'delivery');
  });

  test('reports database outages as temporary, except where that would reveal account state', async () => {
    await stack.stopDatabase();
    assertError(await api.post(REGISTER, { email: 'outage@example.com', password: PASSWORD }), 503, 'database_unavailable');
    assertError(await api.post(CONFIRM, { token: 'A'.repeat(43) }), 503, 'database_unavailable');
    const reply = await api.post(REQUEST, { email: 'outage@example.com' }, { headers: { 'X-Request-ID': 'reserve-failure' } });
    assert.equal(reply.status, 202);
    assert.deepEqual(reply.json, GENERIC);
    assertStage('reserve-failure', 'reserve');
    assert.equal((await api.send('/healthz')).status, 200);
  });

  test('finishes active requests before exiting on SIGTERM', async () => {
    const active = api.post(REQUEST, { email: 'draining@example.com' });
    await sleep(500);
    const exit = stack.terminate();
    await sleep(200);
    await assert.rejects(api.send('/healthz'), { code: 'ECONNREFUSED' });
    assert.equal((await active).status, 202);
    assert.equal(await exit, 0);
  });
});

test('never logs passwords or tokens', assertCleanLogs);
