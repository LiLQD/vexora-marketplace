import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { newIp } from '../support/client.ts';
import { pay } from '../support/payments.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, ME, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, countBy, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const REVIEW = '/api/v1/engagement/reviews/{product_id}';
const REVIEWS = '/api/v1/engagement/public/products/{product_id}/reviews';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const PRICE = 10_000;
const EMPTY = { average_rating: null, review_count: 0, reviews: [], next_cursor: null };
let owner: string;
let bag: string;

async function logIn(email: string, display_name?: string): Promise<string> {
  await activate(email);
  const Cookie = sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
  if (display_name) await send('PATCH', ME, '', { display_name }, Cookie);
  return Cookie;
}
async function send(method: 'POST' | 'PUT' | 'PATCH', path: string, id: string, body: object, Cookie: string, headers = {}) {
  const documentedAs = path.startsWith('/api/v1/cart') ? '/api/v1/cart/items/{product_id}' : path;
  const reply = await api.json(method, path.replace('{id}', id), body, { documentedAs, headers: { Cookie, ...headers } });
  assert.ok(reply.status < 300, reply.text);
  return reply.json;
}
/** Orders and pays for the bag, and has it shipped. */
async function order(buyer: string): Promise<string> {
  await send('PUT', '/api/v1/cart/items/{id}', bag, { quantity: 1 }, buyer);
  const checkout = { shop: 'review-shop', recipient_name: 'An', phone: '0912345678', address: 'x', expected_total: PRICE };
  const { id } = await send('POST', '/api/v1/orders', '', checkout, buyer, { 'Idempotency-Key': randomUUID() });
  await pay(buyer, id);
  for (const status of ['packing', 'shipping', 'delivered']) await send('PUT', '/api/v1/shop-orders/{id}/status', id, { status }, owner);
  return id;
}
async function receive(buyer: string, id: string) {
  const reply = await api.call('POST', `/api/v1/orders/${id}/receipt`, { Cookie: buyer }, '/api/v1/orders/{id}/receipt');
  assert.equal(reply.status, 200, reply.text);
}
const review = (Cookie: string, id: string, body: object, headers = {}) =>
  api.put(REVIEW.replace('{product_id}', id), body, { documentedAs: REVIEW, headers: { Cookie, ...headers } });
const own = (Cookie: string, id: string) => api.call('GET', REVIEW.replace('{product_id}', id), { Cookie }, REVIEW);
const remove = (Cookie: string, id: string, headers = {}, ip?: string) =>
  api.call('DELETE', REVIEW.replace('{product_id}', id), { Cookie, ...headers }, REVIEW, ip);
/** Strangers see the name, but not what an admin told the buyer. */
const publicly = ({ hidden_reason, ...review }: Record<string, unknown>, author_name: string | null) => {
  assert.equal(hidden_reason, null);
  return { ...review, author_name };
};
const browse = (id: string, query = '') => api.call('GET', REVIEWS.replace('{product_id}', id) + query, {}, REVIEWS);

// Runs first: the other tests need this product.
test('starts with a published product', async () => {
  const admin = await logIn(ADMIN);
  owner = await logIn('owner@example.com');
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  const { id: category_id } = await send('POST', '/api/v1/catalog/admin/categories', '', { name: 'Túi', slug: 'bags' }, admin);
  const shop = await send('POST', '/api/v1/vendor/shop', '', { name: 'Shop', slug: 'review-shop', description: 'x' }, owner);
  await send('PUT', '/api/v1/vendor/admin/shops/{id}/review', shop.id, { decision: 'approved', version: '1' }, admin);
  bag = (await send('POST', '/api/v1/catalog/products', '', { name: 'Túi', description: 'x', price: PRICE, category_id }, owner)).id;
  await send('PUT', '/api/v1/catalog/products/{id}/stock', bag, { quantity: 50, expected_quantity: 0 }, owner);
  await send('PUT', '/api/v1/catalog/products/{id}/status', bag, { status: 'published' }, owner);
});

describeRequestRules({
  path: REVIEW.replace('{product_id}', UNKNOWN), documentedAs: REVIEW, method: 'PUT', field: 'rating', integer: true, limit: 16_384, attempts: 30,
  unsupported: ['POST', 'PATCH'], as: 'rules@example.com',
});

describe('reviews', () => {
  test('come from buyers who received the product', async () => {
    const [an, binh] = [await logIn('an@example.com', 'An'), await logIn('binh@example.com')];
    const reply = await browse(bag);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.json, EMPTY);
    assertError(await review(an, bag, { rating: 5 }), 409, 'product_not_received');
    const first = await order(an);
    assertError(await review(an, bag, { rating: 5 }), 409, 'product_not_received');
    await receive(an, first);
    await receive(binh, await order(binh));

    const replies = await Promise.all(Array.from({ length: 5 }, () => review(an, bag.toUpperCase(), { rating: 5, text: ' Đẹp\r\nBền ' })));
    assert.equal(countBy(replies, 200), 5, replies.map(({ text }) => text).join('\n'));
    const saved = replies[0]!.json;
    assert.match(saved.id, UUID_V4);
    assert.deepEqual([saved.rating, saved.text, saved.updated_at], [5, 'Đẹp\nBền', saved.created_at]);
    for (const { json } of replies) assert.deepEqual(json, saved);
    assert.deepEqual((await own(an, bag)).json, saved);
    assertError(await own(binh, bag), 404, 'review_not_found');

    const { json: second } = await review(binh, bag, { rating: 2 });
    assert.equal(second.text, '');
    const { json: edited } = await review(an, bag, { rating: 3, text: 'Tạm' });
    assert.deepEqual([edited.id, edited.created_at, edited.rating], [saved.id, saved.created_at, 3]);
    assert.deepEqual((await browse(bag)).json, {
      average_rating: 2.5,
      review_count: 2,
      reviews: [publicly(second, null), publicly(edited, 'An')],
      next_cursor: null,
    });

    for (let attempt = 0; attempt < 2; attempt++) assert.equal((await remove(binh, bag)).status, 204);
    const { json: left } = await browse(bag);
    assert.deepEqual([left.average_rating, left.review_count], [3, 1]);
  });

  test('are hidden with their product, but not from their author', async () => {
    const chi = await logIn('chi@example.com');
    await receive(chi, await order(chi));
    const set = (status: string) => send('PUT', '/api/v1/catalog/products/{id}/status', bag, { status }, owner);
    await set('draft');
    assertError(await browse(bag), 404, 'product_not_found');
    assert.equal((await review(chi, bag, { rating: 4 })).status, 200);
    assert.equal((await own(chi, bag)).json.rating, 4);
    await set('published');
    assert.equal((await browse(bag)).status, 200);
  });

  test('check who asks, and for what', async () => {
    const user = await logIn('strict@example.com');
    for (const reply of [await own('', bag), await review('', bag, { rating: 5 }), await remove('', bag)]) {
      assertError(reply, 401, 'unauthenticated');
    }
    const crossSite = { 'Sec-Fetch-Site': 'cross-site' };
    for (const reply of [await review(user, bag, { rating: 5 }, crossSite), await remove(user, bag, crossSite)]) {
      assertError(reply, 403, 'cross_origin_request');
    }
    for (const rating of [0, 6]) assertError(await review(user, bag, { rating }), 422, 'validation_failed', ['rating']);
    assertError(await review(user, bag, { rating: 5, text: 'x'.repeat(1_001) }), 422, 'validation_failed', ['text']);
    // The longest text fits, even when every character is escaped.
    const escaped = `{"rating":5,"text":"${'\\ud83d\\ude00'.repeat(1_000)}"}`;
    const reply = await api.json('PUT', REVIEW.replace('{product_id}', bag), escaped, { documentedAs: REVIEW, headers: { Cookie: user } });
    assertError(reply, 409, 'product_not_received');
    for (const unknown of [UNKNOWN, 'x', 'a%00b']) {
      assertError(await browse(unknown), 404, 'product_not_found');
      assertError(await own(user, unknown), 404, 'review_not_found');
      assertError(await review(user, unknown, { rating: 5 }), 409, 'product_not_received');
      assert.equal((await remove(user, unknown)).status, 204);
    }
    for (const query of ['?cursor=x', '?cursor=a&cursor=b']) assertError(await browse(bag, query), 422, 'validation_failed', ['cursor']);
    assert.equal((await api.send(REVIEWS.replace('{product_id}', bag), { method: 'POST' })).status, 405);
  });

  test('limits changes per peer address', async () => {
    const user = await logIn('remover@example.com');
    const ip = newIp();
    for (let i = 0; i < 30; i++) assert.equal((await remove(user, UNKNOWN, {}, ip)).status, 204);
    assertError(await remove(user, UNKNOWN, {}, ip), 429, 'rate_limited');
  });

  // Stops the shared database, so it runs last.
  test('report database outages', async () => {
    const user = await logIn('outage@example.com');
    await stack.stopDatabase();
    for (const reply of [await browse(bag), await own(user, bag), await review(user, bag, { rating: 5 }), await remove(user, bag)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords or tokens', assertCleanLogs);
