import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { eventually } from '../support/client.ts';
import { assertDocumented } from '../support/openapi.ts';
import { UUID_V4, api, assertCleanLogs, stack, useStack } from '../support/suite.ts';

useStack();

describe('HTTP foundation', () => {
  test('reports liveness', async () => {
    const reply = await api.send('/healthz');
    assertDocumented('GET', '/healthz', reply);
    assert.deepEqual(reply.json, { status: 'ok' });
    const head = await api.send('/healthz', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
  });

  test('distinguishes unknown routes from unsupported methods', async () => {
    assert.equal((await api.send('/unknown')).status, 404);
    assert.equal((await api.send('/healthz', { method: 'POST' })).status, 405);
  });

  test('preserves valid request IDs and replaces others', async () => {
    for (const id of ['a', 'Local_check-1.2', 'x'.repeat(128)]) {
      const reply = await api.send('/healthz', { headers: { 'X-Request-ID': id } });
      assert.equal(reply.headers['x-request-id'], id);
    }
    for (const id of ['', 'has space', 'x'.repeat(129), 'semi;colon']) {
      const reply = await api.send('/healthz', { headers: { 'X-Request-ID': id } });
      assert.match(String(reply.headers['x-request-id']), UUID_V4);
    }
    assert.match(String((await api.send('/unknown')).headers['x-request-id']), UUID_V4);
  });

  test('writes JSON access logs with the request ID', async () => {
    await api.send('/healthz?not=logged', { headers: { 'X-Request-ID': 'access-log-check' } });
    const entries = () => stack.logs.split('\n').filter((line) => line.includes('access-log-check'));
    assert.ok(await eventually(() => entries().length > 0), 'no access log');
    const entry = JSON.parse(entries()[0]!);
    assert.equal(entry.request_id, 'access-log-check');
    assert.equal(entry.method, 'GET');
    assert.equal(entry.path, '/healthz');
    assert.equal(entry.status, 200);
    assert.equal(typeof entry.duration, 'number');
    assert.match(entry.time, /Z$/);
  });
});

test('never logs passwords or tokens', assertCleanLogs);
