import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from 'pino';
import { type HttpLogger, pinoHttp } from 'pino-http';
import { assignRequestId } from './request-id.js';

/**
 * Assigns the request ID and writes one flat access log entry per request.
 * Headers, query, and body are never logged.
 */
export function requestLogging(logger: Logger): HttpLogger {
  const started = new WeakMap<IncomingMessage, bigint>();
  const summary = (
    request: IncomingMessage & { originalUrl?: string },
    response: ServerResponse,
  ) => ({
    method: request.method,
    path: (request.originalUrl ?? request.url ?? '').split('?', 1)[0],
    status: response.statusCode,
    duration: Number(process.hrtime.bigint() - (started.get(request) ?? 0n)), // nanoseconds
  });
  return pinoHttp({
    logger,
    // Every log written while handling a request carries only its ID.
    quietReqLogger: true,
    quietResLogger: true,
    customAttributeKeys: { reqId: 'request_id', err: 'error' },
    wrapSerializers: false,
    genReqId: (request, response) => {
      started.set(request, process.hrtime.bigint());
      return assignRequestId(request, response);
    },
    customSuccessObject: summary,
    customErrorObject: summary,
    customSuccessMessage: () => 'HTTP request',
    customErrorMessage: () => 'HTTP request',
  });
}
