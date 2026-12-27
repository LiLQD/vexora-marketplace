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

const environment = z.object({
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
});

export type Config = {
  http: { host: string | undefined; port: number };
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  shutdownTimeoutMs: number;
  database: { url: string; maxConnections: number };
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
  };
}
