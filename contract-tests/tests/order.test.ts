import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { newIp } from '../support/client.ts';
import { pay } from '../support/payments.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, countBy, rememberSecret, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const ORDERS = '/api/v1/orders';
const ORDER = '/api/v1/orders/{id}';
const CANCELLATION = '/api/v1/orders/{id}/cancellation';
const RECEIPT = '/api/v1/orders/{id}/receipt';
const SHOP_ORDERS = '/api/v1/shop-orders';
const SHOP_ORDER = '/api/v1/shop-orders/{id}';
const SHOP_ORDER_STATUS = '/api/v1/shop-orders/{id}/status';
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
const cancel = (Cookie: string, id: string, headers = {}, ip?: string) =>
  api.call('POST', CANCELLATION.replace('{id}', id), { Cookie, ...headers }, CANCELLATION, ip);
const confirm = (Cookie: string, id: string, headers = {}, ip?: string) =>
  api.call('POST', RECEIPT.replace('{id}', id), { Cookie, ...headers }, RECEIPT, ip);
const listSold = (Cookie: string, query = '') => api.call('GET', `${SHOP_ORDERS}${query}`, { Cookie }, SHOP_ORDERS);
const viewSold = (Cookie: string, id: string) => api.call('GET', SHOP_ORDER.replace('{id}', id), { Cookie }, SHOP_ORDER);
const setStep = (Cookie: string, id: string, status: unknown, headers = {}) =>
  api.json('PUT', SHOP_ORDER_STATUS.replace('{id}', id), { status }, { documentedAs: SHOP_ORDER_STATUS, headers: { Cookie, ...headers } });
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

describeRequestRules({
  path: SHOP_ORDER_STATUS.replace('{id}', UNKNOWN), documentedAs: SHOP_ORDER_STATUS, method: 'PUT', field: 'status', limit: 1024, attempts: 60,
  unsupported: ['GET', 'POST', 'PATCH', 'DELETE'], as: 'shop-rules@example.com',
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
      expires_at: order.expires_at, completes_at: null, cancel_reason: null, refund_reason: null,
    };
    const minutes = (Date.parse(order.expires_at) - Date.parse(order.created_at)) / 60_000;
    assert.ok(minutes >= 30 && minutes < 31, String(minutes));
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

  test('can be cancelled until they are paid', async () => {
    const owner = await seller('cancelling');
    const bag = await product(owner, 'Bag', 10_000, 1);
    const buyer = await logIn('cancel@example.com');
    await fill(buyer, bag, 1);
    const key = randomUUID();
    const { json: order } = await place(buyer, details('cancelling', 10_000), key);
    assertError(await cancel('', order.id), 401, 'unauthenticated');
    assertError(await cancel(buyer, order.id, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    for (const id of [order.id, UNKNOWN, 'x']) assertError(await cancel(owner, id), 404, 'order_not_found');
    assert.deepEqual((await view(buyer, order.id)).json, order);

    const cancelled = { ...order, status: 'cancelled', expires_at: null, cancel_reason: 'buyer' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await cancel(buyer, order.id);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.json, cancelled);
    }
    assert.deepEqual((await place(buyer, details('cancelling', 10_000), key)).json, cancelled);
    // The last one is free again, and the cart stays empty.
    assert.equal((await cart(buyer)).total, 0);
    await fill(buyer, bag, 1);
    assert.equal((await place(buyer, details('cancelling', 10_000))).status, 201);

    const ip = newIp();
    for (let i = 0; i < 60; i++) assert.equal((await cancel(buyer, UNKNOWN, {}, ip)).status, 404);
    assertError(await cancel(buyer, UNKNOWN, {}, ip), 429, 'rate_limited');
    for (const method of ['GET', 'PUT', 'DELETE']) {
      assert.equal((await api.send(CANCELLATION.replace('{id}', order.id), { method })).status, 405);
    }
  });

  test('are packed, shipped, and delivered by the shop, and confirmed by the buyer', async () => {
    const [owner, other] = [await seller('fulfilling'), await seller('watching')];
    const bag = await product(owner, 'Bag', 10_000, 5);
    const buyer = await logIn('fulfil@example.com');
    await fill(buyer, bag, 2);
    const { json: order } = await place(buyer, details('fulfilling', 20_000));
    const empty = { orders: [], next_cursor: null };
    // Unpaid orders are hidden from the shop.
    assert.deepEqual((await listSold(owner)).json, empty);
    assertError(await viewSold(owner, order.id), 404, 'order_not_found');
    assertError(await setStep(owner, order.id, 'packing'), 404, 'order_not_found');
    assertError(await confirm(buyer, order.id), 409, 'order_not_shipped');

    await pay(buyer, order.id);
    assertError(await cancel(buyer, order.id), 409, 'order_not_cancellable');
    const summary = { id: order.id, status: 'confirmed', total: 20_000, created_at: order.created_at, completes_at: null, refund_reason: null };
    const sold = { ...summary, items: order.items, recipient: RECIPIENT };
    assert.deepEqual((await listSold(owner)).json, { orders: [summary], next_cursor: null });
    assert.deepEqual((await viewSold(owner, order.id)).json, sold);
    for (const stranger of [other, buyer]) {
      assert.deepEqual((await listSold(stranger)).json, empty);
      assertError(await viewSold(stranger, order.id), 404, 'order_not_found');
      assertError(await setStep(stranger, order.id, 'packing'), 404, 'order_not_found');
    }
    assertError(await setStep(owner, order.id, 'shipping'), 409, 'order_status_conflict');

    const stock = async () => (await api.call('GET', PRODUCT.replace('{id}', bag), { Cookie: owner }, PRODUCT)).json.stock;
    assert.deepEqual(await stock(), { ...(await stock()), quantity: 5, reserved: 2 });
    for (const status of ['packing', 'shipping', 'shipping']) {
      const reply = await setStep(owner, order.id, status);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.json, { ...sold, status });
    }
    assert.deepEqual(await stock(), { ...(await stock()), quantity: 3, reserved: 0 });
    const { json: delivered } = await setStep(owner, order.id, 'delivered');
    const days = (Date.parse(delivered.completes_at) - Date.now()) / 86_400_000;
    assert.ok(days > 6.9 && days < 7.1, String(days));
    assert.deepEqual((await view(buyer, order.id)).json, {
      ...order, status: 'delivered', expires_at: null, completes_at: delivered.completes_at,
    });

    assertError(await confirm(owner, order.id), 404, 'order_not_found');
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await confirm(buyer, order.id);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.json, { ...order, status: 'completed', expires_at: null });
    }
    assert.deepEqual((await listSold(owner, '?status=completed')).json.orders, [{ ...summary, status: 'completed' }]);
    assert.deepEqual((await listSold(owner)).json, empty);
  });

  test('are fulfilled only with a session, the same site, and valid input', async () => {
    const owner = await logIn('strict-shop@example.com');
    for (const reply of [await listSold(''), await viewSold('', UNKNOWN), await setStep('', UNKNOWN, 'packing'), await confirm('', UNKNOWN)]) {
      assertError(reply, 401, 'unauthenticated');
    }
    const foreign = { 'Sec-Fetch-Site': 'same-site' };
    for (const reply of [await setStep(owner, UNKNOWN, 'packing', foreign), await confirm(owner, UNKNOWN, foreign)]) {
      assertError(reply, 403, 'cross_origin_request');
    }
    for (const id of [UNKNOWN, 'x', 'a%00b']) {
      for (const reply of [await viewSold(owner, id), await setStep(owner, id, 'packing'), await confirm(owner, id)]) {
        assertError(reply, 404, 'order_not_found');
      }
    }
    for (const status of ['', 'confirmed', 'completed', 'refunded']) {
      assertError(await setStep(owner, UNKNOWN, status), 422, 'validation_failed', ['status']);
    }
    for (const query of ['?status=pending_payment', '?status=', '?status=packing&status=packing']) {
      assertError(await listSold(owner, query), 422, 'validation_failed', ['status']);
    }
    assertError(await listSold(owner, '?cursor=x'), 422, 'validation_failed', ['cursor']);

    const ip = newIp();
    for (let i = 0; i < 60; i++) assert.equal((await confirm(owner, UNKNOWN, {}, ip)).status, 404);
    assertError(await confirm(owner, UNKNOWN, {}, ip), 429, 'rate_limited');
    for (const path of [SHOP_ORDERS, SHOP_ORDER.replace('{id}', UNKNOWN)]) {
      for (const method of ['POST', 'PATCH', 'DELETE']) assert.equal((await api.send(path, { method })).status, 405);
    }
    assert.equal((await api.send(RECEIPT.replace('{id}', UNKNOWN), { method: 'GET' })).status, 405);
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
    for (const reply of [await place(buyer, details('some-shop', 1_000)), await api.call('GET', ORDERS, { Cookie: buyer }), await view(buyer, UNKNOWN), await cancel(buyer, UNKNOWN), await confirm(buyer, UNKNOWN), await listSold(buyer), await viewSold(buyer, UNKNOWN), await setStep(buyer, UNKNOWN, 'packing')]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords, tokens, or recipients', assertCleanLogs);
