import { randomUUID } from 'node:crypto';
import { signatureOf } from './modules/payment/infrastructure/provider/simulated-provider.js';
import { loadConfig } from './shared/config/config.js';

// Plays the payment provider for local use: sends the API a signed message about a payment.
const { PAYMENT = '', AMOUNT = '', STATUS = 'succeeded' } = process.env;
try {
  const { http, payments } = loadConfig(process.env);
  if (!payments.webhookSecret) throw new Error('PAYMENT_WEBHOOK_SECRET is required');
  if (!PAYMENT || !/^\d+$/.test(AMOUNT)) {
    throw new Error('Usage: make pay PAYMENT=<id> AMOUNT=<whole VND> [STATUS=failed]');
  }
  const report = { payment_id: PAYMENT, transaction_id: randomUUID(), status: STATUS };
  const body = Buffer.from(JSON.stringify({ ...report, amount: Number(AMOUNT) }));
  const host = http.host?.includes(':') ? `[${http.host}]` : (http.host ?? '127.0.0.1');
  const response = await fetch(`http://${host}:${http.port}/api/v1/payments/webhook`, {
    method: 'POST',
    headers: { 'Payment-Signature': signatureOf(payments.webhookSecret, body) },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  console.log(response.ok ? `Reported as ${STATUS}` : `Refused: ${await response.text()}`);
  if (!response.ok) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
