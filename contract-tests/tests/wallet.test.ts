import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pay } from '../support/payments.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, countBy, rememberSecret, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const WALLET = '/api/v1/wallet';
const ENTRIES = '/api/v1/wallet/entries';
const WITHDRAWALS = '/api/v1/wallet/withdrawals';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const TOTAL = 200_000;
const ACCOUNT = '19034567891234';
/** The simulated bank does not know this one. */
const UNKNOWN_ACCOUNT = '0000000000';
const details = { amount: 60_000, bank_name: 'Techcombank', account_number: ACCOUNT, account_name: 'TRAN THI BINH' };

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
const get = (Cookie: string, path: string, documentedAs = path) => api.call('GET', path, { Cookie }, documentedAs);
const view = (Cookie: string, id: string) => get(Cookie, `${WITHDRAWALS}/${id}`, `${WITHDRAWALS}/{id}`);
const withdraw = (Cookie: string, changes = {}, key: string = randomUUID(), headers = {}) =>
  api.post(WITHDRAWALS, { ...details, ...changes }, { headers: { Cookie, 'Idempotency-Key': key, ...headers } });
/** Only the cleanup moves money, at most about 30 seconds later. */
async function eventually(isDone: () => Promise<boolean>) {
  const deadline = Date.now() + 40_000;
  while (!(await isDone())) {
    assert.ok(Date.now() < deadline, 'the cleanup did not finish in time');
    await sleep(500);
  }
}

describeRequestRules({ path: WITHDRAWALS, field: 'bank_name', limit: 4096, attempts: 20, as: 'rules@example.com' });

describe('the wallet', () => {
  test('earns from a completed order, and pays out', async () => {
    rememberSecret(ACCOUNT);
    rememberSecret(details.account_name);
    const [admin, owner, buyer] = [await logIn(ADMIN), await logIn('owner@example.com'), await logIn('buyer@example.com')];
    const { ok, output } = await stack.firstAdmin(ADMIN);
    assert.ok(ok, output);
    const { id: category_id } = await send('POST', '/api/v1/catalog/admin/categories', '', { name: 'Túi', slug: 'bags' }, admin);
    const shop = await send('POST', '/api/v1/vendor/shop', '', { name: 'Shop', slug: 'wallet-shop', description: 'x' }, owner);
    await send('PUT', '/api/v1/vendor/admin/shops/{id}/review', shop.id, { decision: 'approved', version: '1' }, admin);
    const { id: bag } = await send('POST', '/api/v1/catalog/products', '', { name: 'Túi', description: 'x', price: TOTAL, category_id }, owner);
    await send('PUT', '/api/v1/catalog/products/{id}/stock', bag, { quantity: 5, expected_quantity: 0 }, owner);
    await send('PUT', '/api/v1/catalog/products/{id}/status', bag, { status: 'published' }, owner);

    assert.deepEqual((await get(owner, WALLET)).json, { balance: 0 });
    assertError(await withdraw(owner), 409, 'balance_too_low');

    await send('PUT', '/api/v1/cart/items/{id}', bag, { quantity: 1 }, buyer);
    const checkout = { shop: 'wallet-shop', recipient_name: 'An', phone: '0912345678', address: 'x', expected_total: TOTAL };
    const { id: order } = await send('POST', '/api/v1/orders', '', checkout, buyer, { 'Idempotency-Key': randomUUID() });
    await pay(buyer, order);
    for (const status of ['packing', 'shipping', 'delivered']) await send('PUT', '/api/v1/shop-orders/{id}/status', order, { status }, owner);
    const receipt = await api.call('POST', `/api/v1/orders/${order}/receipt`, { Cookie: buyer }, '/api/v1/orders/{id}/receipt');
    assert.equal(receipt.status, 200, receipt.text);
    await eventually(async () => (await get(owner, WALLET)).json.balance !== 0);
    assert.deepEqual((await get(owner, WALLET)).json, { balance: 190_000 });
    const { json: earned } = await get(owner, ENTRIES);
    assert.equal(earned.next_cursor, null);
    const summary = earned.entries.map(({ kind, amount, order_id, withdrawal_id }: any) => [kind, amount, order_id, withdrawal_id]);
    assert.deepEqual(summary.toSorted(), [['commission', -10_000, order, null], ['sale', 200_000, order, null]]);

    const key = randomUUID();
    const replies = await Promise.all(Array.from({ length: 5 }, () => withdraw(owner, { account_number: '1903 4567 891 234' }, key)));
    assert.equal(countBy(replies, 201), 5, replies.map(({ text }) => text).join('\n'));
    const { id, status: _, created_at, ...shown } = replies[0]!.json;
    assert.match(id, UUID_V4);
    assert.deepEqual(shown, { amount: 60_000, bank_name: 'Techcombank', account_last4: '1234' });
    for (const { json } of replies) assert.deepEqual([json.id, json.created_at], [id, created_at]);
    assertError(await withdraw(owner, { amount: 60_001 }, key), 409, 'idempotency_key_reused');
    const { json: rejected } = await withdraw(owner, { account_number: UNKNOWN_ACCOUNT });
    await eventually(async () => (await view(owner, id)).json.status !== 'pending' && (await view(owner, rejected.id)).json.status !== 'pending');
    assert.equal((await view(owner, id)).json.status, 'paid');
    assert.equal((await view(owner, rejected.id)).json.status, 'rejected');
    assert.deepEqual((await get(owner, WALLET)).json, { balance: 130_000 });
    const { json: all } = await get(owner, ENTRIES);
    const [newest] = all.entries;
    assert.deepEqual([newest.kind, newest.amount, newest.order_id, newest.withdrawal_id], ['withdrawal_returned', 60_000, null, rejected.id]);
    assert.equal(all.entries.reduce((sum: number, { amount }: any) => sum + amount, 0), 130_000);
    for (const unknown of [UNKNOWN, 'x', 'a%00b']) assertError(await view(owner, unknown), 404, 'withdrawal_not_found');
    assertError(await view(buyer, id), 404, 'withdrawal_not_found');
  });

  test('checks who asks, and for what', async () => {
    const user = await logIn('no-shop@example.com');
    assert.deepEqual((await get(user, WALLET)).json, { balance: 0 });
    assert.deepEqual((await get(user, ENTRIES)).json, { entries: [], next_cursor: null });
    assertError(await withdraw(user), 409, 'shop_not_approved');
    for (const path of [WALLET, ENTRIES]) assertError(await get('', path), 401, 'unauthenticated');
    assertError(await view('', UNKNOWN), 401, 'unauthenticated');
    assertError(await withdraw(''), 401, 'unauthenticated');
    assertError(await withdraw(user, {}, randomUUID(), { 'Sec-Fetch-Site': 'cross-site' }), 403, 'cross_origin_request');
    for (const query of ['cursor=x', 'cursor=a&cursor=b']) assertError(await get(user, `${ENTRIES}?${query}`, ENTRIES), 422, 'validation_failed', ['cursor']);
    for (const [changes, field] of [
      [{ amount: 49_999 }, 'amount'],
      [{ bank_name: ' ' }, 'bank_name'],
      [{ account_number: '12-34' }, 'account_number'],
      [{ account_name: 'a\u202eb' }, 'account_name'],
    ] as const) {
      assertError(await withdraw(user, changes), 422, 'validation_failed', [field]);
    }
    assertError(await withdraw(user, {}, 'short'), 422, 'validation_failed', ['idempotency_key']);
    for (const path of [WALLET, ENTRIES]) assert.equal((await api.send(path, { method: 'POST' })).status, 405);
  });

  // Stops the shared database, so it runs last.
  test('report database outages', async () => {
    const user = await logIn('outage@example.com');
    await stack.stopDatabase();
    for (const reply of [await get(user, WALLET), await get(user, ENTRIES), await view(user, UNKNOWN), await withdraw(user)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords, tokens, or bank details', assertCleanLogs);
