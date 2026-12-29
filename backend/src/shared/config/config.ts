import { z } from 'zod';

const UNITS_IN_MS = { h: 3_600_000, m: 60_000, s: 1000, ms: 1, us: 1e-3, µs: 1e-3, ns: 1e-6 };

/** Parses durations such as "10s", "500ms", or "1m30s" into milliseconds. */
function parseDuration(value: string): number | undefined {
  if (!/^(\d+(\.\d+)?(h|ms|m|s|us|µs|ns))+$/.test(value)) return undefined;
  let total = 0;
  for (const [, amount, unit] of value.matchAll(/(\d+(?:\.\d+)?)(h|ms|m|s|us|µs|ns)/g)) {
    total += Number(amount) * UNITS_IN_MS[unit as keyof typeof UNITS_IN_MS];
  }
  return total;
}

function parseAddress(value: string): { host: string | undefined; port: number } | undefined {
  const match = /^(?:\[([^[\]]+)\]|([^:[\]]*)):(\d+)$/.exec(value);
  const port = Number(match?.[3]);
  if (!match || port < 1 || port > 65535) return undefined;
  // An empty host listens on every interface.
  return { host: match[1] ?? (match[2] || undefined), port };
}

function isPostgresUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, host } = new URL(value);
  return (protocol === 'postgres:' || protocol === 'postgresql:') && host !== '';
}

/** Turns a parser that returns undefined for bad input into a Zod transform. */
function parsed<T>(parse: (value: string) => T | undefined, message: string) {
  return (value: string, ctx: z.RefinementCtx): T => {
    const result = parse(value);
    if (result === undefined) {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    }
    return result;
  };
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

function parseSmtpAddress(value: string): { host: string; port: number } | undefined {
  const address = parseAddress(value);
  return address?.host === undefined ? undefined : { host: address.host, port: address.port };
}

const environment = z
  .object({
    HTTP_ADDR: z
      .string()
      .default('127.0.0.1:8080')
      .transform(parsed(parseAddress, 'must be host:port with a port between 1 and 65535')),
    LOG_LEVEL: z
      .string()
      .default('INFO')
      .transform((value) => value.toLowerCase())
      .pipe(z.enum(['debug', 'info', 'warn', 'error'], 'must be DEBUG, INFO, WARN, or ERROR')),
    SHUTDOWN_TIMEOUT: z
      .string()
      .default('10s')
      .transform(parsed(parseDuration, 'must be a duration such as 10s or 1m30s'))
      // setTimeout() overflows above this and would fire immediately.
      .refine((ms) => ms > 0 && ms < 2 ** 31, 'must be positive and below 24 days'),
    DATABASE_URL: z
      .string('is required')
      .refine(isPostgresUrl, 'must be a PostgreSQL URL with a host'),
    DATABASE_MAX_CONNS: z
      .string()
      .default('10')
      .refine((value) => /^\d+$/.test(value), 'must be a whole number')
      .transform(Number)
      .refine((value) => value >= 1 && value <= 100, 'must be between 1 and 100'),
    SMTP_ADDR: z
      .string()
      .default('127.0.0.1:1025')
      .transform(parsed(parseSmtpAddress, 'must be host:port')),
    SMTP_FROM: z
      .string()
      .default('no-reply@vexora.local')
      // A plain address: display names, lists, and header injection are rejected.
      .refine(
        (value) => /^[^\s@<>()[\]",:;\\]+@[A-Za-z0-9.-]+$/.test(value),
        'must be a plain email address',
      ),
    SMTP_TLS: z.enum(['none', 'starttls'], 'must be starttls or none').default('none'),
    SMTP_USERNAME: z.string().default(''),
    SMTP_PASSWORD: z.string().default(''),
    PAYMENT_WEBHOOK_SECRET: z.string().min(32, 'must have at least 32 characters').optional(),
  })
  .superRefine((values, ctx) => {
    const problem = (key: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [key], message });
    if ((values.SMTP_USERNAME === '') !== (values.SMTP_PASSWORD === '')) {
      problem('SMTP_USERNAME', 'and SMTP_PASSWORD must be set together');
    }
    if (
      values.SMTP_TLS === 'none' &&
      (!isLoopback(values.SMTP_ADDR.host) || values.SMTP_USERNAME)
    ) {
      problem('SMTP_TLS', 'must be starttls unless the server is on loopback without credentials');
    }
  });

export type Config = {
  http: { host: string | undefined; port: number };
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  shutdownTimeoutMs: number;
  database: { url: string; maxConnections: number };
  smtp: {
    host: string;
    port: number;
    from: string;
    startTls: boolean;
    credentials: { user: string; pass: string } | undefined;
  };
  /** Without a secret, no message from the payment provider is accepted. */
  payments: { webhookSecret: string | undefined };
};

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = environment.safeParse(env);
  if (!result.success) {
    // Name the variable and the rule only: values may contain credentials.
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new Error(`invalid configuration: ${problems.join('; ')}`);
  }
  const values = result.data;
  return {
    http: values.HTTP_ADDR,
    logLevel: values.LOG_LEVEL,
    shutdownTimeoutMs: values.SHUTDOWN_TIMEOUT,
    database: { url: values.DATABASE_URL, maxConnections: values.DATABASE_MAX_CONNS },
    smtp: {
      ...values.SMTP_ADDR,
      from: values.SMTP_FROM,
      startTls: values.SMTP_TLS === 'starttls',
      credentials: values.SMTP_USERNAME
        ? { user: values.SMTP_USERNAME, pass: values.SMTP_PASSWORD }
        : undefined,
    },
    payments: { webhookSecret: values.PAYMENT_WEBHOOK_SECRET },
  };
}
