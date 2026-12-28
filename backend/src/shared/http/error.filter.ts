import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AppError, type ErrorKind } from '../errors/app-error.js';

const STATUS: Record<ErrorKind, number> = {
  bad_request: 400,
  validation: 422,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  too_large: 413,
  media_type: 415,
  throttled: 429,
  unavailable: 503,
};
// Framework errors get fixed text: their own messages can repeat request data.
const FRAMEWORK: Record<number, { code: string; message: string }> = {
  400: { code: 'bad_request', message: 'The request could not be understood' },
  404: { code: 'not_found', message: 'Not found' },
  405: { code: 'method_not_allowed', message: 'Method not allowed' },
};
const INTERNAL = { code: 'internal_error', message: 'An internal error occurred' };

function describe(exception: unknown): {
  status: number;
  body: { code: string; message: string; fields?: Record<string, string> };
} {
  if (exception instanceof AppError) {
    const { code, message, fields } = exception;
    return { status: STATUS[exception.kind], body: { code, message, ...(fields && { fields }) } };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const body = FRAMEWORK[status];
    if (body) return { status, body };
  }
  return { status: 500, body: INTERNAL };
}

/** The only place where errors become HTTP responses. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly logger: PinoLogger,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const { status, body } = describe(exception);
    if (status >= 500) this.logger.error({ error: exception }, 'Request failed');
    if (response.headersSent) {
      // Too late for an error response; do not let a partial one look complete.
      response.destroy();
      return;
    }
    if (status === 429 || status === 503) response.setHeader('Retry-After', '60');
    // The rest of an oversized body is unread, so the connection cannot be reused.
    if (status === 413) response.setHeader('Connection', 'close');
    const requestId = http.getRequest<Request>().id;
    this.adapterHost.httpAdapter.reply(
      response,
      { error: { ...body, request_id: requestId } },
      status,
    );
  }
}
