import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const DATABASE_URL = 'postgres://localhost/vexora';
const defaults = {
  http: { host: '127.0.0.1', port: 8080 },
  logLevel: 'info',
  shutdownTimeoutMs: 10_000,
  database: { url: DATABASE_URL, maxConnections: 10 },
};

describe('loadConfig', () => {
  it.each([
    ['defaults', {}, defaults],
    [
      'overrides',
      {
        HTTP_ADDR: '[::1]:9000',
        LOG_LEVEL: 'debug',
        SHUTDOWN_TIMEOUT: '2s',
        DATABASE_MAX_CONNS: '100',
      },
      {
        http: { host: '::1', port: 9000 },
        logLevel: 'debug',
        shutdownTimeoutMs: 2000,
        database: { url: DATABASE_URL, maxConnections: 100 },
      },
    ],
    ['every interface', { HTTP_ADDR: ':80' }, { ...defaults, http: { host: undefined, port: 80 } }],
    [
      'compound duration',
      { SHUTDOWN_TIMEOUT: '1m1.5s' },
      { ...defaults, shutdownTimeoutMs: 61_500 },
    ],
    ['milliseconds', { SHUTDOWN_TIMEOUT: '250ms' }, { ...defaults, shutdownTimeoutMs: 250 }],
  ])('accepts %s', (_name, env, expected) => {
    expect(loadConfig({ DATABASE_URL, ...env })).toEqual(expected);
  });

  it.each([
    ['HTTP_ADDR', 'localhost'],
    ['HTTP_ADDR', ''],
    ['HTTP_ADDR', ':http'],
    ['HTTP_ADDR', ':0'],
    ['HTTP_ADDR', ':65536'],
    ['HTTP_ADDR', '::1:8080'],
    ['LOG_LEVEL', 'verbose'],
    ['SHUTDOWN_TIMEOUT', 'ten'],
    ['SHUTDOWN_TIMEOUT', '10'],
    ['SHUTDOWN_TIMEOUT', '0s'],
    ['SHUTDOWN_TIMEOUT', '-1s'],
    ['SHUTDOWN_TIMEOUT', '10000h'],
    ['DATABASE_URL', undefined],
    ['DATABASE_URL', ''],
    ['DATABASE_URL', 'https://localhost/db'],
    ['DATABASE_URL', 'postgres:///db'],
    ['DATABASE_MAX_CONNS', '0'],
    ['DATABASE_MAX_CONNS', '101'],
    ['DATABASE_MAX_CONNS', '1.5'],
    ['DATABASE_MAX_CONNS', ''],
  ])('rejects %s=%s', (key, value) => {
    expect(() => loadConfig({ DATABASE_URL, [key]: value })).toThrow(
      `invalid configuration: ${key}`,
    );
  });

  it('does not repeat rejected values', () => {
    const env = { DATABASE_URL: 'mysql://user:hunter2@localhost/db', LOG_LEVEL: 'hunter2' };
    expect(() => loadConfig(env)).toThrow(/DATABASE_URL/);
    expect(() => loadConfig(env)).not.toThrow(/hunter2/);
  });
});
