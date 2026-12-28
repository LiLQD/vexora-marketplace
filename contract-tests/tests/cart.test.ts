import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newIp } from '../support/client.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, activate, api, assertCleanLogs, assertError, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const CART = '/api/v1/cart';
const ITEM = '/api/v1/cart/items/{product_id}';
const CATEGORIES = '/api/v1/catalog/admin/categories';
const PRODUCTS = '/api/v1/catalog/products';
const PRODUCT = '/api/v1/catalog/products/{id}';
const STATUS = '/api/v1/catalog/products/{id}/status';
const STOCK = '/api/v1/catalog/products/{id}/stock';
const SHOP = '/api/v1/vendor/shop';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const SHOP_STATUS = '/api/v1/vendor/admin/shops/{id}/status';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const EMPTY = { shops: [], unavailable_items: [], total: 0 };
let admin: string;
let category: string;

async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}
async function change(method: 'PUT' | 'PATCH', path: string, id: string, body: object, Cookie: string) {
  const reply = await api.json(method, path.replace('{id}', id), body, { documentedAs: path, headers: { Cookie } });
  assert.equal(reply.status, 200, reply.text);
}
async function seller(slug: string) {
  const cookie = await logIn(`${slug}@example.com`);
  const { json } = await api.post(SHOP, { name: `Shop ${slug}`, slug, description: 'x' }, { headers: { Cookie: cookie } });
  await change('PUT', REVIEW, json.id, { decision: 'approved', version: '1' }, admin);
  return { cookie, shopId: json.id as string };
}
async function product(cookie: string, name: string, price: number, quantity: number) {
  const { json } = await api.post(PRODUCTS, { name, description: 'x', price, category_id: category }, { headers: { Cookie: cookie } });
  await change('PUT', STOCK, json.id, { quantity, expected_quantity: 0 }, cookie);
  await change('PUT', STATUS, json.id, { status: 'published' }, cookie);
  return json.id as string;
}
const view = async (Cookie: string) => {
  const reply = await api.call('GET', CART, { Cookie });
  assert.equal(reply.status, 200, reply.text);
  return reply.json;
};
const set = (Cookie: string, id: string, quantity: unknown, headers = {}) =>
  api.put(ITEM.replace('{product_id}', id), { quantity }, { documentedAs: ITEM, headers: { Cookie, ...headers } });
const remove = (Cookie: string, id: string, headers = {}, ip?: string) =>
  api.call('DELETE', ITEM.replace('{product_id}', id), { Cookie, ...headers }, ITEM, ip);
const clear = (Cookie: string, headers = {}) => api.call('DELETE', CART, { Cookie, ...headers });

// Runs first: the other tests need this admin and category.
test('starts with an admin and a category', async () => {
  admin = await logIn(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  category = (await api.post(CATEGORIES, { name: 'Túi', slug: 'bags' }, { headers: { Cookie: admin } })).json.id;
});

describeRequestRules({
  path: ITEM.replace('{product_id}', UNKNOWN), documentedAs: ITEM, method: 'PUT', field: 'quantity', integer: true, limit: 1024, attempts: 60,
  unsupported: ['GET', 'POST', 'PATCH'], as: 'rules@example.com',
});

describe('cart', () => {
  test('collects products of several shops with exact totals', async () => {
    const [one, two] = [await seller('cart-one'), await seller('cart-two')];
    const [bag, hat, cap] = [
      await product(one.cookie, 'Túi', 150_000, 10), await product(two.cookie, 'Mũ', 99_999, 10), await product(one.cookie, 'Nón', 1_000, 10),
    ];
    const buyer = await logIn('buyer@example.com');
    assert.deepEqual(await view(buyer), EMPTY);
    await set(buyer, bag, 1);
    await set(buyer, hat, 3);
    await set(buyer, cap, 2);
    // Sent twice, as after a lost answer.
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await set(buyer, bag.toUpperCase(), 2);
      assert.equal(reply.status, 200, reply.text);
      const line = (product_id: string, name: string, price: number, quantity: number) =>
        ({ product_id, name, price, quantity, line_total: price * quantity, status: 'available' });
      assert.deepEqual(reply.json, {
        shops: [
          { name: 'Shop cart-one', slug: 'cart-one', items: [line(bag, 'Túi', 150_000, 2), line(cap, 'Nón', 1_000, 2)], subtotal: 302_000 },
          { name: 'Shop cart-two', slug: 'cart-two', items: [line(hat, 'Mũ', 99_999, 3)], subtotal: 299_997 },
        ],
        unavailable_items: [],
        total: 601_997,
      });
      assert.deepEqual(await view(buyer), reply.json);
    }
    assert.deepEqual(await view(one.cookie), EMPTY);

    for (let attempt = 0; attempt < 2; attempt++) assert.equal((await remove(buyer, hat)).status, 204);
    assert.equal((await view(buyer)).total, 302_000);
    for (let attempt = 0; attempt < 2; attempt++) assert.equal((await clear(buyer)).status, 204);
    assert.deepEqual(await view(buyer), EMPTY);
  });

  test('follows prices, stock, and visibility', async () => {
    const { cookie, shopId } = await seller('changing');
    const [bag, hat] = [await product(cookie, 'Bag', 10_000, 5), await product(cookie, 'Hat', 20_000, 5)];
    const buyer = await logIn('follower@example.com');
    await set(buyer, bag, 5);
    await set(buyer, hat, 1);
    await change('PATCH', PRODUCT, bag, { price: 12_000, name: 'Big bag' }, cookie);
    let cart = await view(buyer);
    assert.equal(cart.shops[0].items[0].name, 'Big bag');
    assert.equal(cart.total, 80_000);

    await change('PUT', STOCK, bag, { quantity: 4, expected_quantity: 5 }, cookie);
    cart = await view(buyer);
    assert.deepEqual(cart.shops[0].items.map(({ status }: { status: string }) => status), ['not_enough_stock', 'available']);
    assert.equal(cart.shops[0].items[0].quantity, 5);
    assert.equal(cart.total, 20_000);
    assertError(await set(buyer, bag, 5), 409, 'not_enough_stock');
    assert.equal((await set(buyer, bag, 4)).json.total, 68_000);

    await change('PUT', STATUS, hat, { status: 'draft' }, cookie);
    cart = await view(buyer);
    assert.deepEqual(cart.unavailable_items, [{ product_id: hat, name: 'Hat', quantity: 1, status: 'unavailable' }]);
    assert.equal(cart.total, 48_000);
    assertError(await set(buyer, hat, 1), 404, 'product_not_found');

    await change('PUT', SHOP_STATUS, shopId, { status: 'suspended', reason: 'Test' }, admin);
    cart = await view(buyer);
    assert.deepEqual([cart.shops, cart.unavailable_items.length, cart.total], [[], 2, 0]);
    assert.equal(cart.unavailable_items[0].name, 'Big bag');
    assert.equal((await remove(buyer, bag)).status, 204);
    await change('PUT', SHOP_STATUS, shopId, { status: 'approved', reason: 'Test', version: '1' }, admin);
    await change('PUT', STATUS, hat, { status: 'published' }, cookie);
    assert.equal((await view(buyer)).total, 20_000);
  });

  test('refuses missing sessions, other sites, and invalid quantities', async () => {
    const { cookie } = await seller('strict');
    const bag = await product(cookie, 'Bag', 10_000, 500);
    const buyer = await logIn('strict-buyer@example.com');
    for (const reply of [await api.call('GET', CART), await set('', bag, 1), await remove('', bag), await clear('')]) {
      assertError(reply, 401, 'unauthenticated');
    }
    await set(buyer, bag, 99);
    const crossSite = { 'Sec-Fetch-Site': 'same-site' };
    for (const reply of [await set(buyer, bag, 1, crossSite), await remove(buyer, bag, crossSite), await clear(buyer, crossSite)]) {
      assertError(reply, 403, 'cross_origin_request');
    }
    for (const quantity of [0, -1, 100]) assertError(await set(buyer, bag, quantity), 422, 'validation_failed', ['quantity']);
    assertError(await set(buyer, bag, 1.5), 400, 'invalid_json');
    for (const missing of [UNKNOWN, 'x', 'a%00b']) assertError(await set(buyer, missing, 1), 404, 'product_not_found');
    assert.equal((await remove(buyer, 'x')).status, 204);
    assert.equal((await view(buyer)).total, 990_000);
    for (const method of ['POST', 'PUT', 'PATCH']) assert.equal((await api.send(CART, { method })).status, 405);
  });

  test('limits removals per peer address', async () => {
    const buyer = await logIn('remover@example.com');
    const ip = newIp();
    for (let i = 0; i < 60; i++) assert.equal((await remove(buyer, UNKNOWN, {}, ip)).status, 204);
    assertError(await remove(buyer, UNKNOWN, {}, ip), 429, 'rate_limited');
  });

  // Stops the shared database, so it runs last.
  test('reports database outages', async () => {
    const buyer = await logIn('outage@example.com');
    await stack.stopDatabase();
    for (const reply of [await api.call('GET', CART, { Cookie: buyer }), await set(buyer, UNKNOWN, 1), await remove(buyer, UNKNOWN), await clear(buyer)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords or tokens', assertCleanLogs);
