import type { IncomingMessage } from 'node:http';
import type { CookieOptions, Response } from 'express';

// Browsers accept a __Host- cookie only when it is Secure, has Path=/, and names
// no domain, so a sibling subdomain cannot plant one.
const NAME = '__Host-session';
const OPTIONS: CookieOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' };
const LIFETIME_MS = 30 * 24 * 60 * 60_000;

/** Returns an empty string when there is no session cookie. */
export function readSessionCookie(request: IncomingMessage): string {
  const prefix = `${NAME}=`;
  const pairs = (request.headers.cookie ?? '').split(';').map((pair) => pair.trim());
  return pairs.find((pair) => pair.startsWith(prefix))?.slice(prefix.length) ?? '';
}

export function setSessionCookie(response: Response, secret: string): void {
  response.cookie(NAME, secret, { ...OPTIONS, maxAge: LIFETIME_MS });
}

export function clearSessionCookie(response: Response): void {
  response.clearCookie(NAME, OPTIONS);
}
