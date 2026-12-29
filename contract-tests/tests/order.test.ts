import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, countBy, rememberSecret, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const ORDERS = '/api/v1/orders';
const ORDER = '/api/v1/orders/{id}';
const CART = '/api/v1/cart';
const ITEM = '/api/v1/cart/items/{id}';
const CATEGORIES = '/api/v1/catalog/admin/categories';
const PRODUCTS = '/api/v1/catalog/products';
const PRODUCT = '/api/v1/catalog/products/{id}';
const STATUS = '/api/v1/catalog/products/{id}/status';
const STOCK = '/api/v1/catalog/products/{id}/stock';
const SHOP = '/api/v1/vendor/shop';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const RECIPIENT = { name: 'Nguyễn Văn Người-Nhận', phone: '0912345678', address: '12 Phố Bí Mật\nHà Nội' };
let admin: string;
let category: string;

async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}
async function change(method: 'PUT' | 'PATCH', path: string, id: string, body: object, Cookie: string) {
  const documentedAs = path === ITEM ? '/api/v1/cart/items/{product_id}' : path;
  const reply = await api.json(method, path.replace('{id}', id), body, { documentedAs, headers: { Cookie } });
  assert.equal(reply.status, 200, reply.text);
}
async function seller(slug: string) {
  const cookie = await logIn(`${slug}@example.com`);
  const { json } = await api.post(SHOP, { name: `Shop ${slug}`, slug, description: 'x' }, { headers: { Cookie: cookie } });
  await change('PUT', REVIEW, json.id, { decision: 'approved', version: '1' }, admin);
  return cookie;
}
async function product(cookie: string, name: string, price: number, quantity: number) {
  const { json } = await api.post(PRODUCTS, { name, description: 'x', price, category_id: category }, { headers: { Cookie: cookie } });
  await change('PUT', STOCK, json.id, { quantity, expected_quantity: 0 }, cookie);
  await change('PUT', STATUS, json.id, { status: 'published' }, cookie);
  return json.id as string;
}
const fill = (Cookie: string, id: string, quantity: number) => change('PUT', ITEM, id, { quantity }, Cookie);
const cart = async (Cookie: string) => (await api.call('GET', CART, { Cookie })).json;
const list = (Cookie: string, query = '') => api.send(`${ORDERS}${query}`, { headers: { Cookie } });
const view = (Cookie: string, id: string) => api.call('GET', ORDER.replace('{id}', id), { Cookie }, ORDER);
const details = (shop: string, expected_total: unknown) =>
  ({ shop, recipient_name: RECIPIENT.name, phone: '+84 912 345 678', address: RECIPIENT.address, expected_total });
const place = (Cookie: string, body: object, key: string = randomUUID(), headers = {}) =>
  api.post(ORDERS, body, { headers: { Cookie, 'Idempotency-Key': key, ...headers } });

// Runs first: the other tests need this admin and category.
test('starts with an admin and a category', async () => {
  for (const secret of Object.values(RECIPIENT)) rememberSecret(secret);
  rememberSecret('Phố Bí Mật');
  rememberSecret('912 345 678');
  admin = await logIn(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  category = (await api.post(CATEGORIES, { name: 'Túi', slug: 'bags' }, { headers: { Cookie: admin } })).json.id;
});

describeRequestRules({
  path: ORDERS, field: 'shop', limit: 8192, attempts: 20, unsupported: ['PUT', 'PATCH', 'DELETE'], as: 'rules@example.com',
});

describe('orders', () => {
  test('are placed for one shop, once for each key', async () => {
    const [one, two] = [await seller('order-one'), await seller('order-two')];
    const [bag, hat, cap] = [
      await product(one, 'Túi', 150_000, 10), await product(two, 'Mũ', 99_999, 10), await product(one, 'Nón', 1_000, 10),
    ];
    const buyer = await logIn('buyer@example.com');
    assert.deepEqual((await api.call('GET', ORDERS, { Cookie: buyer })).json, { orders: [], next_cursor: null });
    for (const [id, quantity] of [[bag, 2], [hat, 1], [cap, 3]] as const) await fill(buyer, id, quantity);

    const key = randomUUID();
    const replies = await Promise.all(Array.from({ length: 5 }, () => place(buyer, details('order-one', 303_000), key)));
    assert.equal(countBy(replies, 201), 5, replies.map(({ text }) => text).join('\n'));
    const [{ json: order }] = replies as [(typeof replies)[0]];
    for (const { json } of replies) assert.deepEqual(json, order);
    assert.match(order.id, UUID_V4);
    const summary = {
      id: order.id, status: 'pending_payment', shop: { name: 'Shop order-one', slug: 'order-one' }, total: 303_000, created_at: order.created_at,
    };
    assert.deepEqual(order, {
      ...summary,
      items: [
        { product_id: bag, name: 'Túi', price: 150_000, quantity: 2, line_total: 300_000 },
        { product_id: cap, name: 'Nón', price: 1_000, quantity: 3, line_total: 3_000 },
      ],
      recipient: RECIPIENT,
    });
    const rest = await cart(buyer);
    assert.deepEqual([rest.shops.length, rest.total], [1, 99_999]);

    // Later changes do not reach the order, and the stock is held.
    await change('PATCH', PRODUCT, bag, { name: 'Other', price: 2_000 }, one);
    assert.deepEqual((await view(buyer, order.id)).json, order);
    const { json: held } = await api.call('GET', PRODUCT.replace('{id}', bag), { Cookie: one }, PRODUCT);
    assert.equal(held.stock.reserved, 2, JSON.stringify(held));

    const second = await place(buyer, details('order-two', 99_999));
    assert.equal(second.status, 201, second.text);
    const listed = await api.call('GET', ORDERS, { Cookie: buyer });
    assert.deepEqual(listed.json.orders.map(({ id }: { id: string }) => id), [second.json.id, order.id]);
    assert.deepEqual(listed.json.orders[1], summary);

    assertError(await place(buyer, details('order-one', 1), key), 409, 'idempotency_key_reused');
    for (const id of [order.id, UNKNOWN, 'x', 'a%00b']) assertError(await view(two, id), 404, 'order_not_found');
    assert.deepEqual((await api.call('GET', ORDERS, { Cookie: two })).json.orders, []);
  });

  test('are refused as a whole when anything changed', async () => {
    const owner = await seller('refusing');
    const [bag, hat] = [await product(owner, 'Bag', 10_000, 5), await product(owner, 'Hat', 20_000, 5)];
    const buyer = await logIn('refused@example.com');
    const key = randomUUID();
    const attempt = (total: number) => place(buyer, details('refusing', total), key);
    assertError(await attempt(50_000), 409, 'nothing_to_order');
    await fill(buyer, bag, 3);
    await fill(buyer, hat, 1);
    assertError(await place(buyer, details('unknown-shop', 50_000), key), 409, 'nothing_to_order');
    await change('PATCH', PRODUCT, hat, { price: 25_000 }, owner);
    assertError(await attempt(50_000), 409, 'total_changed');
    await change('PUT', STOCK, bag, { quantity: 2, expected_quantity: 5 }, owner);
    assertError(await attempt(55_000), 409, 'not_enough_stock');
    assert.deepEqual((await api.call('GET', ORDERS, { Cookie: buyer })).json.orders, []);
    assert.equal((await cart(buyer)).shops[0].items.length, 2);
    await change('PUT', STOCK, bag, { quantity: 3, expected_quantity: 2 }, owner);
    const placed = await attempt(55_000);
    assert.equal(placed.status, 201, placed.text);

    await fill(owner, hat, 1);
    assertError(await place(owner, details('refusing', 25_000)), 409, 'own_shop');
  });

  test('need a session, the same site, a key, and valid details', async () => {
    const buyer = await logIn('strict@example.com');
    const valid = details('some-shop', 1_000);
    for (const reply of [await place('', valid), await api.call('GET', ORDERS), await view('', UNKNOWN)]) {
      assertError(reply, 401, 'unauthenticated');
    }
    assertError(await place(buyer, valid, undefined, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    assertError(await api.post(ORDERS, valid, { headers: { Cookie: buyer } }), 422, 'validation_failed', ['idempotency_key']);
    for (const key of ['short', 'x'.repeat(65), 'with spaces in the key']) {
      assertError(await place(buyer, valid, key), 422, 'validation_failed', ['idempotency_key']);
    }
    assertError(await place(buyer, {}), 422, 'validation_failed', ['address', 'expected_total', 'phone', 'recipient_name', 'shop']);
    assertError(await place(buyer, { ...valid, phone: '123' }), 422, 'validation_failed', ['phone']);
    assertError(await place(buyer, details('some-shop', 1.5)), 400, 'invalid_json');
    for (const query of ['?cursor=x', '?cursor=', '?cursor=a&cursor=b']) {
      assertError(await list(buyer, query), 422, 'validation_failed', ['cursor']);
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.equal((await api.send(`${ORDERS}/${UNKNOWN}`, { method })).status, 405);
    }
  });

  // Stops the shared database, so it runs last.
  test('report database outages', async () => {
    const buyer = await logIn('outage@example.com');
    await stack.stopDatabase();
    for (const reply of [await place(buyer, details('some-shop', 1_000)), await api.call('GET', ORDERS, { Cookie: buyer }), await view(buyer, UNKNOWN)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords, tokens, or recipients', assertCleanLogs);
