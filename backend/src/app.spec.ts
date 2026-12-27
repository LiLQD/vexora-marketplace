import { once } from 'node:events';
import { Agent, get, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { Controller, Get, type INestApplication, Module, Post } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { AppError, type ErrorKind } from './shared/errors/app-error.js';
import { FoundationModule } from './shared/foundation.module.js';
import { shutdown } from './shared/http/shutdown.js';
import { createLogger } from './shared/logging/logger.js';

let output = '';
const logs = () =>
  output
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
const logger = createLogger('info', { write: (line: string) => void (output += line) });

let failure: unknown;
let started = Promise.withResolvers<void>();
let release = Promise.withResolvers<void>();

@Controller('test')
class TestController {
  @Get('failure')
  fail() {
    throw failure;
  }
  @Get('slow')
  async slow() {
    started.resolve();
    await release.promise;
    return { finished: true };
  }
  @Post('items/:id')
  create() {
    return {};
  }
}
@Module({ imports: [FoundationModule.forRoot(logger)], controllers: [TestController] })
class TestModule {}

async function start(): Promise<{ app: INestApplication<Server>; url: string }> {
  const app = await createApp(TestModule, logger);
  await app.listen(0, '127.0.0.1');
  return { app, url: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}` };
}

describe('HTTP foundation', () => {
  let app: INestApplication<Server>;
  let url: string;
  beforeAll(async () => ({ app, url } = await start()));
  afterAll(() => app.close());
  beforeEach(() => (output = ''));

  it('reports liveness without framework headers', async () => {
    const response = await fetch(`${url}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"status":"ok"}\n');
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.has('x-powered-by')).toBe(false);
    expect(response.headers.has('etag')).toBe(false);
  });

  it.each([
    ['HEAD', '/healthz', 200, null],
    ['GET', '/missing', 404, null],
    ['GET', '/healthz/', 404, null],
    ['GET', '/Healthz', 404, null],
    ['POST', '/healthz', 405, 'GET, HEAD'],
    ['OPTIONS', '/healthz', 405, 'GET, HEAD'],
    ['GET', '/test/items/1', 405, 'POST'],
    ['GET', '/%zz', 400, null],
  ])('%s %s returns %i', async (method, path, status, allow) => {
    const response = await fetch(url + path, {
      method,
      headers: { 'X-Request-ID': 'route-check' },
    });
    expect(response.status).toBe(status);
    expect(response.headers.get('allow')).toBe(allow);
    expect(response.headers.get('x-request-id')).toBe('route-check');
    if (status >= 400) {
      const body = (await response.json()) as { error: { request_id: string } };
      expect(body.error.request_id).toBe('route-check');
    }
    expect(logs()).toContainEqual(
      expect.objectContaining({ request_id: 'route-check', method, path, status }),
    );
  });

  it.each(['a', 'Local_check-1.2', 'x'.repeat(128)])('keeps request ID %s', async (id) => {
    const response = await fetch(`${url}/healthz`, { headers: { 'X-Request-ID': id } });
    expect(response.headers.get('x-request-id')).toBe(id);
  });

  it.each(['', 'has space', 'x'.repeat(129), 'semi;colon'])(
    'replaces request ID "%s"',
    async (id) => {
      const response = await fetch(`${url}/healthz`, { headers: { 'X-Request-ID': id } });
      expect(response.headers.get('x-request-id')).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    },
  );

  it('writes one flat access log without the query or headers', async () => {
    const headers = { Authorization: 'secret-header', 'X-Request-ID': 'access-log' };
    await fetch(`${url}/healthz?token=secret-query`, { headers });
    const entries = logs();
    expect(entries).toEqual([
      {
        level: 'INFO',
        time: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
        request_id: 'access-log',
        method: 'GET',
        path: '/healthz',
        status: 200,
        duration: expect.any(Number),
        msg: 'HTTP request',
      },
    ]);
    expect(entries[0]!.duration).toBeGreaterThan(1000);
  });

  it.each<[ErrorKind, number, string | null]>([
    ['bad_request', 400, null],
    ['conflict', 409, null],
    ['too_large', 413, null],
    ['media_type', 415, null],
    ['validation', 422, null],
    ['throttled', 429, '60'],
    ['unavailable', 503, '60'],
  ])('maps %s errors to %i', async (kind, status, retryAfter) => {
    failure = new AppError(kind, 'some_code', 'Safe message', {
      fields: { email: 'is invalid' },
      cause: new Error('hidden cause'),
    });
    const response = await fetch(`${url}/test/failure`, { headers: { 'X-Request-ID': 'mapped' } });
    expect(response.status).toBe(status);
    expect(response.headers.get('retry-after')).toBe(retryAfter);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: {
        code: 'some_code',
        message: 'Safe message',
        fields: { email: 'is invalid' },
        request_id: 'mapped',
      },
    });
    // Only server-side failures are logged, with their cause.
    expect(output.includes('hidden cause')).toBe(status >= 500);
  });

  it('hides unexpected errors and logs them without extra properties', async () => {
    failure = Object.assign(new Error('internal detail'), { parameters: ['secret-parameter'] });
    const response = await fetch(`${url}/test/failure`, { headers: { 'X-Request-ID': 'crash' } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'internal_error', message: 'An internal error occurred', request_id: 'crash' },
    });
    expect(logs()).toContainEqual(
      expect.objectContaining({
        level: 'ERROR',
        msg: 'Request failed',
        request_id: 'crash',
        error: expect.objectContaining({ message: 'internal detail' }),
      }),
    );
    expect(output).not.toContain('secret-parameter');
  });

  it('closes connections that do not finish their headers', async () => {
    const socket = connect(Number(new URL(url).port), '127.0.0.1');
    socket.on('error', () => undefined).resume();
    await once(socket, 'connect');
    const startedAt = performance.now();
    socket.write('GET /healthz HTTP/1.1\r\n');
    await once(socket, 'close');
    const elapsed = performance.now() - startedAt;
    expect(elapsed).toBeGreaterThan(4000);
    expect(elapsed).toBeLessThan(9000);
  }, 12_000);
});

describe('shutdown', () => {
  beforeEach(() => {
    started = Promise.withResolvers();
    release = Promise.withResolvers();
  });

  it('drains active requests, including on kept-alive connections', async () => {
    const { app, url } = await start();
    const agent = new Agent({ keepAlive: true });
    const response = new Promise<string>((resolve, reject) => {
      get(`${url}/test/slow`, { agent }, (incoming) => {
        let body = '';
        incoming.setEncoding('utf8').on('data', (chunk) => (body += chunk));
        incoming.on('end', () => resolve(body));
      }).on('error', reject);
    });
    await started.promise;
    let stopped = false;
    const stopping = shutdown(app, 5000).then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    await expect(fetch(`${url}/healthz`)).rejects.toThrow();

    const released = performance.now();
    release.resolve();
    expect(await response).toBe('{"finished":true}\n');
    await stopping;
    expect(performance.now() - released).toBeLessThan(1000);
    agent.destroy();
  });

  it('closes active requests at the deadline', async () => {
    const { app, url } = await start();
    const response = fetch(`${url}/test/slow`);
    const outcome = expect(response).rejects.toThrow();
    await started.promise;
    await expect(shutdown(app, 50)).rejects.toThrow('did not finish within 50ms');
    await outcome;
    release.resolve();
  });
});
