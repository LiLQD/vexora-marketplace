import { type DestinationStream, type Logger, pino } from 'pino';

/**
 * Keeps only these fields. Driver errors carry extra properties, such as query
 * parameters, that must never be logged. Adapters are still responsible for
 * translating errors whose message contains sensitive data.
 */
function serializeError(error: unknown): unknown {
  if (!(error instanceof Error)) return { message: 'non-error value thrown' };
  return {
    type: error.name,
    message: error.message,
    stack: error.stack,
    ...(error.cause === undefined ? {} : { cause: serializeError(error.cause) }),
  };
}

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: null,
      timestamp: () => `,"time":"${new Date().toISOString()}"`,
      formatters: { level: (label) => ({ level: label.toUpperCase() }) },
      serializers: { error: serializeError },
    },
    // Synchronous writes, so nothing is lost when the process exits.
    destination ?? pino.destination({ dest: 1, sync: true }),
  );
}
