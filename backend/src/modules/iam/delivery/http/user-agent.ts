import type { IncomingMessage } from 'node:http';

/** What the client calls itself, to help users recognize their sessions. Never proof of anything. */
export function readUserAgent(request: IncomingMessage): string | null {
  const text = (request.headers['user-agent'] ?? '').replaceAll(/\p{Cc}/gu, ' ');
  return text.trim().slice(0, 255).trimEnd() || null;
}
