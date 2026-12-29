import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const DATABASE_URL = 'postgres://localhost/vexora';
const defaults = {
  http: { host: '127.0.0.1', port: 8080 },
  logLevel: 'info',
  shutdownTimeoutMs: 10_000,
  database: { url: DATABASE_URL, maxConnections: 10 },
  smtp: {
    host: '127.0.0.1',
    port: 1025,
    from: 'no-reply@vexora.local',
    startTls: false,
    credentials: undefined,
  },
  payments: { webhookSecret: undefined },
};
const remoteSmtp = {
  SMTP_ADDR: 'smtp.example.com:587',
  SMTP_TLS: 'starttls',
  SMTP_USERNAME: 'user',
  SMTP_PASSWORD: 'secret',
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
        ...defaults,
        http: { host: '::1', port: 9000 },
        logLevel: 'debug',
        shutdownTimeoutMs: 2000,
        database: { url: DATABASE_URL, maxConnections: 100 },
      },
    ],
    [
      'remote SMTP',
      remoteSmtp,
      {
        ...defaults,
        smtp: {
          ...defaults.smtp,
          host: 'smtp.example.com',
          port: 587,
          startTls: true,
          credentials: { user: 'user', pass: 'secret' },
        },
      },
    ],
    ['empty credentials', { SMTP_USERNAME: '', SMTP_PASSWORD: '' }, defaults],
    ['every interface', { HTTP_ADDR: ':80' }, { ...defaults, http: { host: undefined, port: 80 } }],
    [
      'compound duration',
      { SHUTDOWN_TIMEOUT: '1m1.5s' },
      { ...defaults, shutdownTimeoutMs: 61_500 },
    ],
    [
      'payment secret',
      { PAYMENT_WEBHOOK_SECRET: 'x'.repeat(32) },
      { ...defaults, payments: { webhookSecret: 'x'.repeat(32) } },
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
    ['SMTP_ADDR', 'missing-port'],
    ['SMTP_ADDR', ':25'],
    ['SMTP_FROM', 'Vexora <no-reply@example.com>'],
    ['SMTP_FROM', 'user@example.com\r\nBcc: other@example.com'],
    ['SMTP_FROM', 'a@example.com,b@example.com'],
    ['SMTP_TLS', 'ssl'],
  ])('rejects %s=%s', (key, value) => {
    expect(() => loadConfig({ DATABASE_URL, [key]: value })).toThrow(
      `invalid configuration: ${key}`,
    );
  });

  it.each([
    ['remote plaintext', { SMTP_ADDR: 'smtp.example.com:25' }],
    ['lookalike loopback', { SMTP_ADDR: '127.0.0.1.example.com:25' }],
    ['plaintext credentials', { SMTP_USERNAME: 'user', SMTP_PASSWORD: 'hunter2' }],
    ['a username alone', { ...remoteSmtp, SMTP_PASSWORD: '' }],
    ['a password alone', { ...remoteSmtp, SMTP_USERNAME: '', SMTP_PASSWORD: 'hunter2' }],
  ])('rejects SMTP with %s', (_name, env) => {
    expect(() => loadConfig({ DATABASE_URL, ...env })).toThrow(/^invalid configuration: SMTP_/);
    expect(() => loadConfig({ DATABASE_URL, ...env })).not.toThrow(/hunter2/);
  });

  it('does not repeat rejected values', () => {
    const env = { DATABASE_URL: 'mysql://user:hunter2@localhost/db', LOG_LEVEL: 'hunter2' };
    expect(() => loadConfig(env)).toThrow(/DATABASE_URL/);
    expect(() => loadConfig(env)).not.toThrow(/hunter2/);
  });
});
