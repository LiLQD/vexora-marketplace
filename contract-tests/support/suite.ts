import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { Client, Mailbox, type Reply } from './client.ts';
import { Stack } from './stack.ts';

export const REGISTER = '/api/v1/iam/registrations';
export const REQUEST = '/api/v1/iam/email-verifications';
export const CONFIRM = '/api/v1/iam/email-verifications/confirm';
export const LOGIN = '/api/v1/iam/sessions';
export const LOGOUT = '/api/v1/iam/sessions/current';
export const ME = '/api/v1/iam/me';
export const PASSWORD = 'a unique long passphrase';
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const GENERIC = { message: 'If this account is eligible, a verification email will be sent' };

export let stack: Stack;
export let api: Client;
export let mail: Mailbox;
const secrets = new Set<string>([PASSWORD]);

/** Gives the calling test file its own API, database, and mailbox. */
export function useStack(): void {
  before(async () => {
    stack = await Stack.start();
    api = new Client(stack.baseUrl);
    mail = new Mailbox(stack.mailUrl);
  });
  after(() => stack?.dispose());
}

export function assertError(reply: Reply, status: number, code: string, fields?: string[]): void {
  assert.equal(reply.status, status, reply.text);
  assert.equal(reply.json.error.code, code);
  assert.equal(reply.json.error.request_id, reply.headers['x-request-id']);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.deepEqual(Object.keys(reply.json.error.fields ?? {}).sort(), fields ?? []);
  assert.equal(reply.headers['retry-after'], status === 429 || status === 503 ? '60' : undefined);
}
export const countBy = (replies: Reply[], status: number) => replies.filter((reply) => reply.status === status).length;

export async function register(email: string): Promise<void> {
  const reply = await api.post(REGISTER, { email });
  assert.equal(reply.status, 201, reply.text);
}
export async function requestToken(email: string): Promise<string> {
  const reply = await api.post(REQUEST, { email });
  assert.equal(reply.status, 202, reply.text);
  const token = await mail.token(email);
  secrets.add(token);
  return token;
}

/** Adds a value that must never appear in the logs. */
export function rememberSecret(secret: string): void {
  secrets.add(secret);
}

export async function rememberToken(email: string): Promise<void> {
  secrets.add(await mail.token(email));
}

export function assertStage(requestId: string, stage: string): void {
  const entries = stack.logs.split('\n').filter((line) => line.includes(requestId)).map((line) => JSON.parse(line));
  assert.ok(entries.some((entry) => entry.stage === stage), `no "${stage}" stage logged: ${JSON.stringify(entries)}`);
}

/** Checks everything logged so far, so call it at the end of a file. */
export function assertCleanLogs(): void {
  assert.ok(stack.logs.length > 0, 'no logs captured');
  for (const secret of secrets) assert.ok(!stack.logs.includes(secret), 'secret found in logs');
  assert.ok(!stack.logs.includes('$argon2id$'), 'password hash found in logs');
  for (const line of stack.logs.trim().split('\n')) assert.doesNotThrow(() => JSON.parse(line), `not JSON: ${line}`);
}
