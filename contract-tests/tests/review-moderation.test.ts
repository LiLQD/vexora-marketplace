import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { newIp } from '../support/client.ts';
import { pay } from '../support/payments.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, ME, PASSWORD, activate, api, assertCleanLogs, assertError, countBy, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const OWN = '/api/v1/engagement/reviews/{product_id}';
const PUBLIC = '/api/v1/engagement/public/products/{product_id}/reviews';
const REPLY = '/api/v1/engagement/seller/reviews/{id}/reply';
const ADMIN = '/api/v1/engagement/admin/reviews';
const ONE = `${ADMIN}/{id}`;
const STATUS = `${ONE}/status`;
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const PRICE = 10_000;
let admin: string;
let otherAdmin: string;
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
async function openShop(Cookie: string, slug: string, reviewer: string): Promise<string> {
  const { id } = await send('POST', '/api/v1/vendor/shop', '', { name: 'Shop', slug, description: 'x' }, Cookie);
  await send('PUT', '/api/v1/vendor/admin/shops/{id}/review', id, { decision: 'approved', version: '1' }, reviewer);
  return id;
}
async function publish(Cookie: string, category_id: string): Promise<string> {
  const { id } = await send('POST', '/api/v1/catalog/products', '', { name: 'Túi', description: 'x', price: PRICE, category_id }, Cookie);
  await send('PUT', '/api/v1/catalog/products/{id}/stock', id, { quantity: 50, expected_quantity: 0 }, Cookie);
  await send('PUT', '/api/v1/catalog/products/{id}/status', id, { status: 'published' }, Cookie);
  return id;
}
/** Buys the product, receives it, and reviews it. */
async function review(buyer: string, shop: string, product: string, seller: string, body: object): Promise<string> {
  await send('PUT', '/api/v1/cart/items/{id}', product, { quantity: 1 }, buyer);
  const checkout = { shop, recipient_name: 'An', phone: '0912345678', address: 'x', expected_total: PRICE };
  const { id } = await send('POST', '/api/v1/orders', '', checkout, buyer, { 'Idempotency-Key': randomUUID() });
  await pay(buyer, id);
  for (const status of ['packing', 'shipping', 'delivered']) await send('PUT', '/api/v1/shop-orders/{id}/status', id, { status }, seller);
  const receipt = await api.call('POST', `/api/v1/orders/${id}/receipt`, { Cookie: buyer }, '/api/v1/orders/{id}/receipt');
  assert.equal(receipt.status, 200, receipt.text);
  const reply = await own('PUT', buyer, product, body);
  assert.equal(reply.status, 200, reply.text);
  return reply.json.id;
}
const own = (method: 'GET' | 'PUT' | 'DELETE', Cookie: string, product: string, body?: object) => {
  const path = OWN.replace('{product_id}', product);
  return body ? api.json(method, path, body, { documentedAs: OWN, headers: { Cookie } }) : api.call(method, path, { Cookie }, OWN);
};
const browse = async (product: string) => (await api.call('GET', PUBLIC.replace('{product_id}', product), {}, PUBLIC)).json;
const answer = (Cookie: string, id: string, text: string, headers = {}) =>
  api.put(REPLY.replace('{id}', id), { text }, { documentedAs: REPLY, headers: { Cookie, ...headers } });
const retract = (Cookie: string, id: string, headers = {}, ip?: string) =>
  api.call('DELETE', REPLY.replace('{id}', id), { Cookie, ...headers }, REPLY, ip);
const decide = (Cookie: string, id: string, status: string, reason = 'Spam', headers = {}) =>
  api.put(STATUS.replace('{id}', id), { status, reason }, { documentedAs: STATUS, headers: { Cookie, ...headers } });
const view = (Cookie: string, id: string) => api.call('GET', ONE.replace('{id}', id), { Cookie }, ONE);
const hidden = (Cookie: string, query = '') => api.call('GET', ADMIN + query, { Cookie }, ADMIN);

// Runs first: the other tests need these accounts and this product.
let category: string;
test('starts with two admins and a published product', async () => {
  admin = await logIn('admin@example.com');
  const { ok, output } = await stack.firstAdmin('admin@example.com');
  assert.ok(ok, output);
  otherAdmin = await logIn('other-admin@example.com');
  const { json: me } = await api.call('GET', ME, { Cookie: otherAdmin });
  const roles = '/api/v1/iam/admin/users/{id}/roles';
  await send('PUT', roles, me.id, { roles: ['admin'], current_password: PASSWORD }, admin);
  owner = await logIn('owner@example.com');
  category = (await send('POST', '/api/v1/catalog/admin/categories', '', { name: 'Túi', slug: 'bags' }, admin)).id;
  await openShop(owner, 'review-shop', admin);
  bag = await publish(owner, category);
});

describeRequestRules({
  path: REPLY.replace('{id}', UNKNOWN), documentedAs: REPLY, method: 'PUT', field: 'text', limit: 16_384, attempts: 30,
  unsupported: ['GET', 'POST', 'PATCH'], as: 'rules@example.com',
});

describe('replies', () => {
  test('come from the seller of the product, once per review', async () => {
    const buyer = await logIn('an@example.com');
    const id = await review(buyer, 'review-shop', bag, owner, { rating: 2, text: 'Tạm' });
    const replies = await Promise.all(Array.from({ length: 5 }, () => answer(owner, id.toUpperCase(), ' Cảm\r\nơn ')));
    assert.equal(countBy(replies, 200), 5, replies.map(({ text }) => text).join('\n'));
    const reply = replies[0]!.json;
    assert.deepEqual([reply.text, reply.updated_at], ['Cảm\nơn', reply.created_at]);
    for (const { json } of replies) assert.deepEqual(json, reply);
    assert.deepEqual((await browse(bag)).reviews[0].reply, reply);
    assert.deepEqual((await own('GET', buyer, bag)).json.reply, reply);

    const { json: edited } = await answer(owner, id, 'Xin lỗi');
    assert.deepEqual([edited.text, edited.created_at], ['Xin lỗi', reply.created_at]);
    assert.deepEqual((await own('PUT', buyer, bag, { rating: 3 })).json.reply, edited);

    const stranger = await logIn('other-owner@example.com');
    for (const reply of [await answer(stranger, id, 'x'), await retract(stranger, id)]) assertError(reply, 409, 'shop_not_approved');
    await openShop(stranger, 'other-shop', admin);
    for (const reply of [await answer(stranger, id, 'x'), await retract(stranger, id)]) assertError(reply, 404, 'review_not_found');
    assert.deepEqual((await browse(bag)).reviews[0].reply, edited);

    for (let attempt = 0; attempt < 2; attempt++) assert.equal((await retract(owner, id)).status, 204);
    assert.equal((await browse(bag)).reviews[0].reply, null);
    assert.equal((await own('DELETE', buyer, bag)).status, 204);
  });

  test('check who asks, and for what', async () => {
    for (const reply of [await answer('', UNKNOWN, 'x'), await retract('', UNKNOWN)]) assertError(reply, 401, 'unauthenticated');
    const crossSite = { 'Sec-Fetch-Site': 'cross-site' };
    for (const reply of [await answer(owner, UNKNOWN, 'x', crossSite), await retract(owner, UNKNOWN, crossSite)]) {
      assertError(reply, 403, 'cross_origin_request');
    }
    for (const text of ['', 'x'.repeat(1_001)]) assertError(await answer(owner, UNKNOWN, text), 422, 'validation_failed', ['text']);
    // The longest reply fits, even when every character is escaped.
    const escaped = `{"text":"${'\\ud83d\\ude00'.repeat(1_000)}"}`;
    const reply = await api.json('PUT', REPLY.replace('{id}', UNKNOWN), escaped, { documentedAs: REPLY, headers: { Cookie: owner } });
    assertError(reply, 404, 'review_not_found');
    for (const id of [UNKNOWN, 'x', 'a%00b']) {
      for (const reply of [await answer(owner, id, 'x'), await retract(owner, id)]) assertError(reply, 404, 'review_not_found');
    }
    const ip = newIp();
    for (let i = 0; i < 30; i++) assert.equal((await retract(owner, UNKNOWN, {}, ip)).status, 404);
    assertError(await retract(owner, UNKNOWN, {}, ip), 429, 'rate_limited');
  });
});

describe('moderation', () => {
  test('hides a review from everyone but its buyer, and restores it', async () => {
    const [buyer, happy] = [await logIn('binh@example.com'), await logIn('chi@example.com')];
    const id = await review(buyer, 'review-shop', bag, owner, { rating: 1, text: 'Gọi 0900' });
    const good = await review(happy, 'review-shop', bag, owner, { rating: 5 });
    await answer(owner, id, 'Xin lỗi');
    const before = await browse(bag);
    assert.deepEqual([before.average_rating, before.review_count], [3, 2]);

    const { status, json: judged } = await decide(admin, id.toUpperCase(), 'hidden', ' Phone\r\nnumber ');
    assert.equal(status, 200);
    assert.deepEqual([judged.id, judged.status, judged.hidden_reason, judged.product_id], [id, 'hidden', 'Phone\nnumber', bag]);
    assertError(await decide(admin, id, 'hidden'), 409, 'review_already_hidden');
    const { average_rating, review_count, reviews } = await browse(bag);
    assert.deepEqual([average_rating, review_count, reviews.map(({ id }: { id: string }) => id)], [5, 1, [good]]);
    assert.deepEqual((await hidden(admin)).json, { reviews: [judged], next_cursor: null });

    assert.equal((await own('GET', buyer, bag)).json.hidden_reason, 'Phone\nnumber');
    assertError(await own('PUT', buyer, bag, { rating: 1 }), 409, 'review_hidden');
    assertError(await own('DELETE', buyer, bag), 409, 'review_hidden');
    for (const reply of [await answer(owner, id, 'x'), await retract(owner, id)]) assertError(reply, 404, 'review_not_found');

    const { json: restored } = await decide(otherAdmin, id, 'visible', 'Fine');
    assert.deepEqual([restored.status, restored.hidden_at, restored.hidden_reason], ['visible', null, null]);
    assertError(await decide(admin, id, 'visible'), 409, 'review_not_hidden');
    assert.deepEqual(await browse(bag), before);
    const { json: viewed } = await view(admin, id);
    const { history, ...current } = viewed;
    assert.deepEqual(current, restored);
    assert.deepEqual(
      history.map((change: Record<string, unknown>) => [change.status, change.reason, change.rating, change.text, change.reply]),
      [['visible', 'Fine', 1, 'Gọi 0900', 'Xin lỗi'], ['hidden', 'Phone\nnumber', 1, 'Gọi 0900', 'Xin lỗi']],
    );
    assert.notEqual(history[0].actor_id, history[1].actor_id);
    assert.equal((await own('DELETE', buyer, bag)).status, 204);
    assertError(await view(admin, id), 404, 'review_not_found');
  });

  test('is up to another admin for their own review and shop', async () => {
    const written = await review(admin, 'review-shop', bag, owner, { rating: 4 });
    assertError(await decide(admin, written, 'hidden'), 409, 'own_review');
    assert.equal((await decide(otherAdmin, written, 'hidden')).status, 200);
    assertError(await decide(admin, written, 'visible'), 409, 'own_review');

    await openShop(admin, 'admin-shop', otherAdmin);
    const product = await publish(admin, category);
    const received = await review(await logIn('dung@example.com'), 'admin-shop', product, admin, { rating: 1 });
    // Also after taking the product down.
    await send('PUT', '/api/v1/catalog/products/{id}/status', product, { status: 'draft' }, admin);
    assertError(await decide(admin, received, 'hidden'), 409, 'own_shop');
    assert.equal((await decide(otherAdmin, received, 'hidden')).status, 200);
  });

  test('is for admins only, and strict about requests', async () => {
    const user = await logIn('strict@example.com');
    for (const [Cookie, status, code] of [['', 401, 'unauthenticated'], [user, 403, 'admin_required']] as const) {
      for (const reply of [await hidden(Cookie), await view(Cookie, UNKNOWN), await decide(Cookie, UNKNOWN, 'hidden')]) {
        assertError(reply, status, code);
      }
    }
    assertError(await decide(admin, UNKNOWN, 'hidden', 'x', { 'Sec-Fetch-Site': 'cross-site' }), 403, 'cross_origin_request');
    assertError(await decide(admin, UNKNOWN, 'gone', ''), 422, 'validation_failed', ['reason', 'status']);
    assertError(await decide(admin, UNKNOWN, 'hidden', 'x'.repeat(501)), 422, 'validation_failed', ['reason']);
    const escaped = `{"status":"hidden","reason":"${'\\ud83d\\ude00'.repeat(500)}"}`;
    const longest = await api.json('PUT', STATUS.replace('{id}', UNKNOWN), escaped, { documentedAs: STATUS, headers: { Cookie: admin } });
    assertError(longest, 404, 'review_not_found');
    for (const id of [UNKNOWN, 'x', 'a%00b']) {
      for (const reply of [await view(admin, id), await decide(admin, id, 'hidden')]) assertError(reply, 404, 'review_not_found');
    }
    for (const query of ['?cursor=x', '?cursor=a&cursor=b']) assertError(await hidden(admin, query), 422, 'validation_failed', ['cursor']);
    for (const path of [ADMIN, ONE.replace('{id}', UNKNOWN)]) assert.equal((await api.send(path, { method: 'POST' })).status, 405);

    const body = (text: string, headers = {}, ip?: string) =>
      api.json('PUT', STATUS.replace('{id}', UNKNOWN), text, { documentedAs: STATUS, ip, headers: { Cookie: admin, ...headers } });
    assertError(await body('{"status":1}'), 400, 'invalid_json');
    assertError(await body('{}', { 'Content-Type': 'text/plain' }), 415, 'unsupported_media_type');
    assertError(await body('{}'.padEnd(8193)), 413, 'body_too_large');
    const ip = newIp();
    for (let i = 0; i < 30; i++) assertError(await body('{', {}, ip), 400, 'invalid_json');
    assertError(await body('{', {}, ip), 429, 'rate_limited');
  });

  // Stops the shared database, so it runs last.
  test('reports database outages', async () => {
    await stack.stopDatabase();
    for (const reply of [
      await hidden(admin), await view(admin, UNKNOWN), await decide(admin, UNKNOWN, 'hidden'), await answer(owner, UNKNOWN, 'x'), await retract(owner, UNKNOWN),
    ]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords or tokens', assertCleanLogs);
