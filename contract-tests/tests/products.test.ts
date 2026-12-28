import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const PRODUCTS = '/api/v1/catalog/products';
const PRODUCT = '/api/v1/catalog/products/{id}';
const STATUS = '/api/v1/catalog/products/{id}/status';
const STOCK = '/api/v1/catalog/products/{id}/stock';
const SHOP = '/api/v1/vendor/shop';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const SHOP_STATUS = '/api/v1/vendor/admin/shops/{id}/status';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const DETAILS = { name: 'Túi vải', description: 'Handmade.\nCotton.', price: 150_000 };
let admin: string;
let category: { id: string; name: string; slug: string };

async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}
const put = (path: string, id: string, body: object, Cookie: string, headers = {}) =>
  api.put(path.replace('{id}', id), body, { documentedAs: path, headers: { Cookie, ...headers } });
async function seller(slug: string) {
  const cookie = await logIn(`${slug}@example.com`);
  const { json } = await api.post(SHOP, { name: slug, slug, description: 'x' }, { headers: { Cookie: cookie } });
  assert.equal((await put(REVIEW, json.id, { decision: 'approved', version: '1' }, admin)).status, 200);
  return { cookie, shopId: json.id as string };
}
const create = (Cookie: string, body: unknown = DETAILS, headers = {}) => api.post(PRODUCTS, body, { headers: { Cookie, ...headers } });
const find = (Cookie: string, id: string) => api.call('GET', PRODUCT.replace('{id}', id), { Cookie }, PRODUCT);
const update = (Cookie: string, id: string, body: unknown, headers = {}) =>
  api.patch(PRODUCT.replace('{id}', id), body, { documentedAs: PRODUCT, headers: { Cookie, ...headers } });
const setStatus = (Cookie: string, id: string, status: string, headers = {}) => put(STATUS, id, { status }, Cookie, headers);
const setStock = (Cookie: string, id: string, quantity: number, expected_quantity: number, headers = {}) =>
  put(STOCK, id, { quantity, expected_quantity }, Cookie, headers);
const list = (Cookie: string, query = '') => api.call('GET', PRODUCTS + query, { Cookie }, PRODUCTS);

// Runs first: the other tests need this admin and category.
test('starts with one admin and a category', async () => {
  admin = await logIn(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  const reply = await api.post('/api/v1/catalog/admin/categories', { name: 'Túi', slug: 'bags' }, { headers: { Cookie: admin } });
  assert.equal(reply.status, 201, reply.text);
  category = reply.json;
});

const unknown = (path: string) => ({ path: path.replace('{id}', UNKNOWN), documentedAs: path });
describeRequestRules({
  path: PRODUCTS, field: 'name', limit: 65_536, attempts: 30, unsupported: ['PUT', 'DELETE'], as: 'rules-create@example.com',
});
describeRequestRules({
  ...unknown(PRODUCT), method: 'PATCH', field: 'name', limit: 65_536, attempts: 60, unsupported: ['POST', 'PUT', 'DELETE'],
  as: 'rules-update@example.com',
});
describeRequestRules({
  ...unknown(STATUS), method: 'PUT', field: 'status', limit: 1024, attempts: 60, unsupported: ['GET', 'POST', 'DELETE'],
  as: 'rules-status@example.com',
});
describeRequestRules({
  ...unknown(STOCK), method: 'PUT', field: 'quantity', integer: true, limit: 1024, attempts: 60, unsupported: ['GET', 'POST', 'DELETE'],
  as: 'rules-stock@example.com',
});

describe('products', () => {
  test('are created as drafts, edited, published, and taken back', async () => {
    const { cookie } = await seller('journey');
    const created = await create(cookie, { ...DETAILS, name: `  ${DETAILS.name} `, category_id: category.id });
    assert.equal(created.status, 201, created.text);
    const { id, created_at, updated_at, ...rest } = created.json;
    assert.match(id, UUID_V4);
    assert.ok(created_at && updated_at);
    assert.deepEqual(rest, { ...DETAILS, status: 'draft', category, stock: { quantity: 0, reserved: 0, available: 0 } });
    assert.deepEqual((await find(cookie, id.toUpperCase())).json, created.json);

    const updated = await update(cookie, id, { price: 1_000_000_000 });
    assert.equal(updated.status, 200, updated.text);
    assert.deepEqual(updated.json, { ...created.json, price: 1_000_000_000, updated_at: updated.json.updated_at });
    assert.equal((await setStatus(cookie, id, 'published')).json.status, 'published');
    assert.equal((await update(cookie, id, { name: 'Bag' })).json.status, 'published');
    assert.equal((await setStatus(cookie, id, 'draft')).json.status, 'draft');

    const { description, ...summary } = (await find(cookie, id)).json;
    assert.equal(description, DETAILS.description);
    assert.deepEqual((await list(cookie)).json, { products: [summary], next_cursor: null });
  });

  test('need an approved shop to be created or published', async () => {
    const cookie = await logIn('waiting@example.com');
    assertError(await create(cookie), 409, 'shop_not_approved');
    assert.deepEqual((await list(cookie)).json, { products: [], next_cursor: null });
    await api.post(SHOP, { name: 'Waiting', slug: 'waiting', description: 'x' }, { headers: { Cookie: cookie } });
    assertError(await create(cookie), 409, 'shop_not_approved');

    const owner = await seller('suspended');
    const { id } = (await create(owner.cookie, { ...DETAILS, category_id: category.id })).json;
    assert.equal((await setStatus(owner.cookie, id, 'published')).status, 200);
    assert.equal((await put(SHOP_STATUS, owner.shopId, { status: 'suspended', reason: 'Test' }, admin)).status, 200);
    assertError(await create(owner.cookie), 409, 'shop_not_approved');
    assert.equal((await update(owner.cookie, id, { name: 'Corrected' })).status, 200);
    assert.equal((await setStatus(owner.cookie, id, 'draft')).status, 200);
    assertError(await setStatus(owner.cookie, id, 'published'), 409, 'shop_not_approved');
  });

  test('stay invisible to other sellers', async () => {
    const [one, two] = [await seller('one-shop'), await seller('two-shop')];
    const { id } = (await create(one.cookie)).json;
    const without = await logIn('no-shop@example.com');
    for (const cookie of [two.cookie, without]) {
      assertError(await find(cookie, id), 404, 'product_not_found');
      assertError(await update(cookie, id, { name: 'Stolen' }), 404, 'product_not_found');
      assertError(await setStatus(cookie, id, 'draft'), 404, 'product_not_found');
      assert.deepEqual((await list(cookie)).json.products, []);
    }
    for (const missing of [UNKNOWN, 'x']) assertError(await find(one.cookie, missing), 404, 'product_not_found');
    assert.equal((await find(one.cookie, id)).json.name, DETAILS.name);
  });

  test('refuse missing sessions, other sites, and invalid details', async () => {
    const { cookie } = await seller('careful');
    const { id } = (await create(cookie)).json;
    for (const reply of [await create(''), await list(''), await find('', id), await update('', id, {}), await setStatus('', id, 'draft')]) {
      assertError(reply, 401, 'unauthenticated');
    }
    const crossSite = { 'Sec-Fetch-Site': 'same-site' };
    assertError(await create(cookie, DETAILS, crossSite), 403, 'cross_origin_request');
    assertError(await update(cookie, id, { price: 1_000 }, crossSite), 403, 'cross_origin_request');
    assertError(await setStatus(cookie, id, 'published', crossSite), 403, 'cross_origin_request');

    assertError(await create(cookie, {}), 422, 'validation_failed', ['description', 'name', 'price']);
    assertError(await update(cookie, id, {}), 422, 'validation_failed');
    assertError(await setStatus(cookie, id, 'sold'), 422, 'validation_failed', ['status']);
    assertError(await list(cookie, '?cursor=x'), 422, 'validation_failed', ['cursor']);
    for (const price of ['999', '1000000001', '-5000', '0']) {
      assertError(await update(cookie, id, `{"price":${price}}`), 422, 'validation_failed', ['price']);
    }
    for (const price of ['"5000"', '5000.5', '5000.0', '5e3', '05000', 'null', '99999999999999999999']) {
      assertError(await update(cookie, id, `{"price":${price}}`), 400, 'invalid_json');
    }
    assert.equal((await find(cookie, id)).json.price, DETAILS.price);
  });

  test('have a stock that changes only from the value the seller saw', async () => {
    const [{ cookie, shopId }, other] = [await seller('stock'), await seller('stock-other')];
    const { id } = (await create(cookie)).json;
    // The second time stands for a client that never saw the first answer.
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await setStock(cookie, id, 1_000_000, 0);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.json.stock, { quantity: 1_000_000, reserved: 0, available: 1_000_000 });
    }
    assertError(await setStock(cookie, id, 5, 0), 409, 'stock_changed');
    assert.equal((await list(cookie)).json.products[0].stock.quantity, 1_000_000);

    assertError(await setStock(other.cookie, id, 5, 1_000_000), 404, 'product_not_found');
    assertError(await setStock('', id, 5, 1_000_000), 401, 'unauthenticated');
    const crossSite = { 'Sec-Fetch-Site': 'same-site' };
    assertError(await setStock(cookie, id, 5, 1_000_000, crossSite), 403, 'cross_origin_request');
    assertError(await setStock(cookie, id, -1, 1_000_001), 422, 'validation_failed', ['expected_quantity', 'quantity']);

    assert.equal((await put(SHOP_STATUS, shopId, { status: 'suspended', reason: 'Test' }, admin)).status, 200);
    assert.equal((await setStock(cookie, id, 5, 1_000_000)).json.stock.available, 5);
  });

  test('accept the longest texts even when fully escaped', async () => {
    const { cookie } = await seller('longest');
    const [name, description] = [120, 5_000].map((length) => '\\ud83d\\udd11'.repeat(length));
    const reply = await create(cookie, `{"name":"${name}","description":"${description}","price":1000}`);
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.json.description, '🔑'.repeat(5_000));
  });

  test('are listed in pages, the newest first', async () => {
    const { cookie } = await seller('pages');
    const names = Array.from({ length: 21 }, (_, i) => `Product ${i}`);
    for (const name of names) assert.equal((await create(cookie, { ...DETAILS, name })).status, 201);
    const first = (await list(cookie)).json;
    assert.equal(first.products.length, 20);
    const last = (await list(cookie, `?cursor=${first.next_cursor}`)).json;
    assert.equal(last.next_cursor, null);
    const all = [...first.products, ...last.products].map(({ name }) => name);
    assert.deepEqual(all, names.toReversed());
  });

  // Stops the shared database, so it runs last.
  test('report database outages', async () => {
    const { cookie } = await seller('outage');
    const { id } = (await create(cookie)).json;
    await stack.stopDatabase();
    for (const reply of [await create(cookie), await list(cookie), await find(cookie, id), await setStatus(cookie, id, 'published'), await setStock(cookie, id, 5, 0)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords or tokens', assertCleanLogs);
