import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const REQUEST_ID_HEADER = 'X-Request-ID';

/** Keeps a caller's bounded, printable request ID; otherwise creates a UUID v4. */
export function assignRequestId(request: IncomingMessage, response: ServerResponse): string {
  const received = request.headers['x-request-id'];
  const id =
    typeof received === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(received)
      ? received
      : randomUUID();
  response.setHeader(REQUEST_ID_HEADER, id);
  return id;
}
