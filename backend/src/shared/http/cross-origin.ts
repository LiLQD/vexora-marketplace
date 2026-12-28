import type { IncomingMessage } from 'node:http';
import { AppError } from '../errors/app-error.js';

/**
 * Refuses requests that a browser sent for a page of another origin. Browsers
 * set these headers themselves, so a page cannot forge them. Other clients
 * usually send neither, and do not attach a victim's cookies on their own.
 */
export function rejectCrossOrigin(request: IncomingMessage): void {
  const site = request.headers['sec-fetch-site'];
  const { origin, host } = request.headers;
  // "none" is a request the user made directly. Origin covers older browsers.
  const allowed =
    site === undefined
      ? origin === undefined || (URL.canParse(origin) && new URL(origin).host === host)
      : site === 'same-origin' || site === 'none';
  if (!allowed) {
    const message = 'Requests from other sites are not allowed';
    throw new AppError('forbidden', 'cross_origin_request', message);
  }
}
