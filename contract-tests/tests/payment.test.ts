import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { newIp } from '../support/client.ts';
import { PAYMENTS, WEBHOOK, pay, report, sign, startPayment } from '../support/payments.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import { PAYMENT_SECRET } from '../support/stack.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, countBy, rememberSecret, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const PAYMENT = '/api/v1/payments/{id}';
const ORDERS = '/api/v1/orders';
const SHOP_ORDERS = '/api/v1/shop-orders';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const TOTAL = 20_000;
let owner: string;
let bag: string;

async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}
async function send(method: 'POST' | 'PUT', path: string, id: string, body: object, Cookie: string, headers = {}) {
  const documentedAs = path.startsWith('/api/v1/cart') ? '/api/v1/cart/items/{product_id}' : path;
  const reply = await api.json(method, path.replace('{id}', id), body, { documentedAs, headers: { Cookie, ...headers } });
  assert.ok(reply.status < 300, reply.text);
  return reply.json;
}
/** An unpaid order for two bags. */
async function newOrder(buyer: string): Promise<string> {
  await send('PUT', '/api/v1/cart/items/{id}', bag, { quantity: 2 }, buyer);
  const details = { shop: 'paid-shop', recipient_name: 'An', phone: '0912345678', address: 'x', expected_total: TOTAL };
  return (await send('POST', ORDERS, '', details, buyer, { 'Idempotency-Key': randomUUID() })).id;
}
const view = (Cookie: string, id: string) => api.call('GET', PAYMENT.replace('{id}', id), { Cookie }, PAYMENT);
/** The cleanup may already have returned the money. */
const assertGoesBack = (status: string) => assert.ok(['refund_due', 'refunded'].includes(status), status);
const refund = (Cookie: string, orders: string, id: string, headers = {}, ip?: string) =>
  api.call('POST', `${orders}/${id}/refund`, { Cookie, ...headers }, `${orders}/{id}/refund`, ip);
const orderStatus = async (Cookie: string, id: string) =>
  (await api.call('GET', `${ORDERS}/${id}`, { Cookie }, `${ORDERS}/{id}`)).json.status;
const message = (payment_id: string, changes = {}) => ({ payment_id, transaction_id: randomUUID(), status: 'succeeded', amount: TOTAL, ...changes });

// Runs first: the other tests need this shop and product.
test('starts with a product to buy', async () => {
  rememberSecret(PAYMENT_SECRET);
  const admin = await logIn(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  const { id: category_id } = await send('POST', '/api/v1/catalog/admin/categories', '', { name: 'Túi', slug: 'bags' }, admin);
  owner = await logIn('owner@example.com');
  const shop = await send('POST', '/api/v1/vendor/shop', '', { name: 'Shop', slug: 'paid-shop', description: 'x' }, owner);
  await send('PUT', '/api/v1/vendor/admin/shops/{id}/review', shop.id, { decision: 'approved', version: '1' }, admin);
  const product = { name: 'Túi', description: 'x', price: TOTAL / 2, category_id };
  bag = (await send('POST', '/api/v1/catalog/products', '', product, owner)).id;
  await send('PUT', '/api/v1/catalog/products/{id}/stock', bag, { quantity: 100, expected_quantity: 0 }, owner);
  await send('PUT', '/api/v1/catalog/products/{id}/status', bag, { status: 'published' }, owner);
});

describeRequestRules({ path: PAYMENTS, field: 'order_id', limit: 1024, attempts: 20, as: 'rules@example.com' });

describe('payments', () => {
  test('confirm an order once the provider reports the money', async () => {
    const buyer = await logIn('buyer@example.com');
    const order = await newOrder(buyer);
    const key = randomUUID();
    const replies = await Promise.all(Array.from({ length: 5 }, () => startPayment(buyer, order, key)));
    assert.equal(countBy(replies, 201), 5, replies.map(({ text }) => text).join('\n'));
    const [{ json: payment }] = replies as [(typeof replies)[0]];
    for (const { json } of replies) assert.deepEqual(json, payment);
    assert.match(payment.id, UUID_V4);
    const { created_at } = payment;
    assert.deepEqual(payment, { id: payment.id, order_id: order, amount: TOTAL, status: 'pending', received_amount: null, created_at });
    assert.deepEqual((await startPayment(buyer, order)).json, payment);
    assert.deepEqual((await view(buyer, payment.id)).json, payment);

    const paid = message(payment.id);
    const reports = await Promise.all(Array.from({ length: 5 }, () => report(paid)));
    assert.equal(countBy(reports, 204), 5, reports.map(({ text }) => text).join('\n'));
    assert.deepEqual((await view(buyer, payment.id)).json, { ...payment, status: 'paid', received_amount: TOTAL });
    assert.equal(await orderStatus(buyer, order), 'confirmed');
    assertError(await startPayment(buyer, order), 409, 'order_not_payable');
    assertError(await report(message(payment.id)), 409, 'transaction_conflict');

    for (const id of [payment.id, UNKNOWN, 'x', 'a%00b']) assertError(await view(owner, id), 404, 'payment_not_found');
    const other = await newOrder(buyer);
    assertError(await startPayment(buyer, other, key), 409, 'idempotency_key_reused');
    for (const id of [other, UNKNOWN, 'x']) assertError(await startPayment(owner, id), 404, 'order_not_found');
  });

  test('can fail and be tried again, and owe back what cannot pay', async () => {
    const buyer = await logIn('retry@example.com');
    const order = await newOrder(buyer);
    const { json: first } = await startPayment(buyer, order);
    assert.equal((await report(message(first.id, { status: 'failed' }))).status, 204);
    assert.deepEqual((await view(buyer, first.id)).json, { ...first, status: 'failed' });
    const { json: second } = await startPayment(buyer, order);
    assert.equal((await report(message(second.id, { amount: 1 }))).status, 204);
    const { status, ...rest } = (await view(buyer, second.id)).json;
    assertGoesBack(status);
    assert.deepEqual({ ...rest, status: 'pending' }, { ...second, received_amount: 1 });
    assert.equal(await orderStatus(buyer, order), 'pending_payment');
    const third = await pay(buyer, order);
    assert.equal((await view(buyer, third)).json.status, 'paid');

    const cancelled = await newOrder(buyer);
    const { json: late } = await startPayment(buyer, cancelled);
    await api.call('POST', `${ORDERS}/${cancelled}/cancellation`, { Cookie: buyer }, `${ORDERS}/{id}/cancellation`);
    assert.equal((await report(message(late.id))).status, 204);
    assertGoesBack((await view(buyer, late.id)).json.status);
    assert.equal(await orderStatus(buyer, cancelled), 'cancelled');
    assertError(await startPayment(buyer, cancelled), 409, 'order_not_payable');
  });

  test('are refunded for the buyer until packing, and for the seller until shipping', async () => {
    const buyer = await logIn('refund@example.com');
    const [early, packed, unpaid] = [await newOrder(buyer), await newOrder(buyer), await newOrder(buyer)];
    const payment = await pay(buyer, early);
    await pay(buyer, packed);
    const reserved = async () => (await api.call('GET', `/api/v1/catalog/products/${bag}`, { Cookie: owner }, '/api/v1/catalog/products/{id}')).json.stock.reserved;
    const before = await reserved();

    assertError(await refund('', ORDERS, early), 401, 'unauthenticated');
    assertError(await refund(buyer, ORDERS, early, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    for (const id of [early, UNKNOWN, 'x']) {
      assertError(await refund(owner, ORDERS, id), 404, 'order_not_found');
      assertError(await refund(buyer, SHOP_ORDERS, id), 404, 'order_not_found');
    }
    assertError(await refund(buyer, ORDERS, unpaid), 409, 'order_not_refundable');
    assertError(await refund(owner, SHOP_ORDERS, unpaid), 404, 'order_not_found');

    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await refund(buyer, ORDERS, early);
      assert.equal(reply.status, 200, reply.text);
      const { status, ...rest } = reply.json;
      assertGoesBack(status);
      assert.deepEqual(rest, { order_id: early, amount: TOTAL });
    }
    const { json: ended } = await api.call('GET', `${ORDERS}/${early}`, { Cookie: buyer }, `${ORDERS}/{id}`);
    assert.deepEqual([ended.status, ended.refund_reason], ['refunded', 'buyer']);
    assert.equal(await reserved(), before - 2);

    await send('PUT', `${SHOP_ORDERS}/{id}/status`, packed, { status: 'packing' }, owner);
    assertError(await refund(buyer, ORDERS, packed), 409, 'order_not_refundable');
    assert.equal((await refund(owner, SHOP_ORDERS, packed)).status, 200);
    const { json: sold } = await api.call('GET', `${SHOP_ORDERS}/${packed}`, { Cookie: owner }, `${SHOP_ORDERS}/{id}`);
    assert.deepEqual([sold.status, sold.refund_reason], ['refunded', 'seller']);

    // Nobody has to ask for the money itself: the API returns it at most about 30 seconds later.
    const deadline = Date.now() + 40_000;
    while ((await view(buyer, payment)).json.status !== 'refunded' && Date.now() < deadline) await sleep(500);
    assert.equal((await view(buyer, payment)).json.status, 'refunded');

    const ip = newIp();
    for (let i = 0; i < 60; i++) assert.equal((await refund(buyer, ORDERS, UNKNOWN, {}, ip)).status, 404);
    assertError(await refund(owner, SHOP_ORDERS, UNKNOWN, {}, ip), 429, 'rate_limited');
    for (const path of [ORDERS, SHOP_ORDERS]) assert.equal((await api.send(`${path}/${early}/refund`)).status, 405);
  });

  test('believe only fresh messages with the right signature', async () => {
    const buyer = await logIn('forged@example.com');
    const order = await newOrder(buyer);
    const { json: payment } = await startPayment(buyer, order);
    const body = JSON.stringify(message(payment.id));
    const now = Math.floor(Date.now() / 1000);
    const forged = [
      '', 'x', sign(body, { secret: 'another_secret_of_32_characters__' }), sign(`${body} `), sign(body, { time: now - 360 }), sign(body, { time: now + 360 }),
    ];
    for (const signature of forged) assertError(await report(body, signature), 401, 'invalid_signature');
    // A session is no proof either.
    const reply = await api.json('POST', WEBHOOK, body, { headers: { Cookie: buyer } });
    assertError(reply, 401, 'invalid_signature');
    assert.deepEqual((await view(buyer, payment.id)).json, payment);

    for (const invalid of ['', '{', '[]', '{}', message(payment.id, { status: 'x' }), message(payment.id, { amount: 1.5 }), message(payment.id, { extra: 'x' })]) {
      assertError(await report(invalid), 400, 'invalid_json');
    }
    assertError(await report(' '.repeat(4097)), 413, 'body_too_large');
    for (const id of [UNKNOWN, 'x']) assertError(await report(message(id)), 404, 'payment_not_found');
    for (const method of ['PUT', 'DELETE']) assert.equal((await api.send(WEBHOOK, { method })).status, 405);
  });

  test('need a session, the same site, a key, and an order', async () => {
    const buyer = await logIn('strict@example.com');
    for (const reply of [await startPayment('', UNKNOWN), await view('', UNKNOWN)]) assertError(reply, 401, 'unauthenticated');
    assertError(await startPayment(buyer, UNKNOWN, undefined, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    assertError(await api.post(PAYMENTS, { order_id: UNKNOWN }, { headers: { Cookie: buyer } }), 422, 'validation_failed', ['idempotency_key']);
    assertError(await startPayment(buyer, '', 'short'), 422, 'validation_failed', ['idempotency_key', 'order_id']);
    for (const method of ['PUT', 'PATCH', 'DELETE']) assert.equal((await api.send(`${PAYMENTS}/${UNKNOWN}`, { method })).status, 405);
  });

  // Stops the shared database, so it runs last.
  test('report database outages', async () => {
    const buyer = await logIn('outage@example.com');
    await stack.stopDatabase();
    for (const reply of [await startPayment(buyer, UNKNOWN), await view(buyer, UNKNOWN), await report(message(UNKNOWN)), await refund(buyer, ORDERS, UNKNOWN), await refund(buyer, SHOP_ORDERS, UNKNOWN)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords, tokens, or the payment secret', assertCleanLogs);
