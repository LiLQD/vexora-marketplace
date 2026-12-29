import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import type { Reply } from './client.ts';
import { PAYMENT_SECRET } from './stack.ts';
import { api } from './suite.ts';

export const PAYMENTS = '/api/v1/payments';
export const WEBHOOK = '/api/v1/payments/webhook';

export const sign = (body: string, { secret = PAYMENT_SECRET, time = Math.floor(Date.now() / 1000) } = {}) =>
  `t=${time},v1=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`;

/** Sends a message as the payment provider. */
export function report(message: object | string, signature?: string): Promise<Reply> {
  const body = typeof message === 'string' ? message : JSON.stringify(message);
  return api.json('POST', WEBHOOK, body, { headers: { 'Payment-Signature': signature ?? sign(body) } });
}

export const startPayment = (Cookie: string, order_id: unknown, key: string = randomUUID(), headers = {}) =>
  api.post(PAYMENTS, { order_id }, { headers: { Cookie, 'Idempotency-Key': key, ...headers } });

/** Pays for an order in full. Returns the ID of the payment. */
export async function pay(Cookie: string, orderId: string): Promise<string> {
  const { json: payment } = await startPayment(Cookie, orderId);
  const reply = await report({ payment_id: payment.id, transaction_id: randomUUID(), status: 'succeeded', amount: payment.amount });
  assert.equal(reply.status, 204, reply.text);
  return payment.id;
}
