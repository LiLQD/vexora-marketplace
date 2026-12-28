import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newIp } from '../support/client.ts';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const CATEGORIES = '/api/v1/catalog/categories';
const ADMIN_CATEGORIES = '/api/v1/catalog/admin/categories';
const CATEGORY = '/api/v1/catalog/admin/categories/{id}';
const PRODUCTS = '/api/v1/catalog/products';
const PRODUCT = '/api/v1/catalog/products/{id}';
const PRODUCT_STATUS = '/api/v1/catalog/products/{id}/status';
const SHOP = '/api/v1/vendor/shop';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const ROLES = '/api/v1/iam/admin/users/{id}/roles';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const DETAILS = { name: 'Túi vải', description: 'Handmade', price: 150_000 };
let admin: string;

async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}
const put = (path: string, id: string, body: object, Cookie: string) =>
  api.put(path.replace('{id}', id), body, { documentedAs: path, headers: { Cookie } });
async function seller(slug: string) {
  const cookie = await logIn(`${slug}@example.com`);
  const { json } = await api.post(SHOP, { name: slug, slug, description: 'x' }, { headers: { Cookie: cookie } });
  assert.equal((await put(REVIEW, json.id, { decision: 'approved', version: '1' }, admin)).status, 200);
  return cookie;
}
const list = () => api.call('GET', CATEGORIES);
const create = (name: string, slug: string, Cookie = admin, headers = {}) =>
  api.post(ADMIN_CATEGORIES, { name, slug }, { headers: { Cookie, ...headers } });
const rename = (id: string, name: string, Cookie = admin, headers = {}) =>
  api.patch(CATEGORY.replace('{id}', id), { name }, { documentedAs: CATEGORY, headers: { Cookie, ...headers } });
const remove = (id: string, Cookie = admin, headers = {}, ip?: string) =>
  api.call('DELETE', CATEGORY.replace('{id}', id), { Cookie, ...headers }, CATEGORY, ip);
const createProduct = (Cookie: string, body: object = DETAILS) => api.post(PRODUCTS, body, { headers: { Cookie } });
const choose = (Cookie: string, id: string, category_id: unknown) =>
  api.patch(PRODUCT.replace('{id}', id), { category_id }, { documentedAs: PRODUCT, headers: { Cookie } });

// Runs first: the other tests need this admin.
test('starts with one admin and no categories', async () => {
  admin = await logIn(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  const reply = await list();
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(reply.json, { categories: [] });
});

const makeAdmin = (email: string) => async () => {
  const { json } = await api.post(LOGIN, { email, password: PASSWORD });
  assert.equal((await put(ROLES, json.id, { roles: ['admin'], current_password: PASSWORD }, admin)).status, 200);
};
describeRequestRules({
  path: ADMIN_CATEGORIES, field: 'name', limit: 1024, attempts: 30, unsupported: ['GET', 'PUT', 'DELETE'],
  as: 'rules-create@example.com', prepare: makeAdmin('rules-create@example.com'),
});
describeRequestRules({
  path: CATEGORY.replace('{id}', UNKNOWN), documentedAs: CATEGORY, method: 'PATCH', field: 'name', limit: 1024, attempts: 30,
  unsupported: ['GET', 'POST', 'PUT'], as: 'rules-rename@example.com', prepare: makeAdmin('rules-rename@example.com'),
});

describe('categories', () => {
  test('are created, renamed, listed for anyone, and deleted', async () => {
    const created = await create('  Đồ chơi ', 'toys');
    assert.equal(created.status, 201, created.text);
    const { id, ...rest } = created.json;
    assert.match(id, UUID_V4);
    assert.deepEqual(rest, { name: 'Đồ chơi', slug: 'toys' });
    const bags = (await create('Balo', 'backpacks')).json;
    const renamed = await rename(id.toUpperCase(), 'Đồ chơi trẻ em');
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(renamed.json, { id, name: 'Đồ chơi trẻ em', slug: 'toys' });
    assert.deepEqual((await list()).json, { categories: [bags, renamed.json] });

    assertError(await create('ĐỒ CHƠI TRẺ EM', 'other'), 409, 'name_taken');
    assertError(await create('Other', 'toys'), 409, 'slug_taken');
    assertError(await rename(id, 'balo'), 409, 'name_taken');

    for (const category of [id, bags.id]) assert.equal((await remove(category)).status, 204);
    assert.deepEqual((await list()).json, { categories: [] });
    for (const missing of [id, UNKNOWN, 'x']) {
      assertError(await remove(missing), 404, 'category_not_found');
      assertError(await rename(missing, 'New'), 404, 'category_not_found');
    }
  });

  test('refuse everyone but admins, other sites, and invalid details', async () => {
    const user = await logIn('user@example.com');
    const { id } = (await create('Guarded', 'guarded')).json;
    for (const reply of [await create('New', 'new-one', user), await rename(id, 'New', user), await remove(id, user)]) {
      assertError(reply, 403, 'admin_required');
    }
    for (const reply of [await create('New', 'new-one', ''), await rename(id, 'New', ''), await remove(id, '')]) {
      assertError(reply, 401, 'unauthenticated');
    }
    const crossSite = { 'Sec-Fetch-Site': 'same-site' };
    for (const reply of [
      await create('New', 'new-one', admin, crossSite), await rename(id, 'New', admin, crossSite), await remove(id, admin, crossSite),
    ]) {
      assertError(reply, 403, 'cross_origin_request');
    }
    assertError(await create('', 'No'), 422, 'validation_failed', ['name', 'slug']);
    assertError(await rename(id, 'x'.repeat(61)), 422, 'validation_failed', ['name']);
    const slugChange = await api.patch(CATEGORY.replace('{id}', id), { name: 'New', slug: 'moved' }, { documentedAs: CATEGORY, headers: { Cookie: admin } });
    assertError(slugChange, 400, 'invalid_json');
    assert.deepEqual((await list()).json.categories, [{ id, name: 'Guarded', slug: 'guarded' }]);
    assert.equal((await api.send(CATEGORIES, { method: 'POST' })).status, 405);
    const escaped = await api.json('POST', ADMIN_CATEGORIES, `{"name":"${'\\ud83d\\udd11'.repeat(60)}","slug":"${'x'.repeat(50)}"}`, { headers: { Cookie: admin } });
    assert.equal(escaped.status, 201, escaped.text);
  });

  test('limit deletions per peer address', async () => {
    const ip = newIp();
    for (let i = 0; i < 30; i++) assertError(await remove(UNKNOWN, admin, {}, ip), 404, 'category_not_found');
    assertError(await remove(UNKNOWN, admin, {}, ip), 429, 'rate_limited');
  });
});

describe('products', () => {
  test('need a category to be published, and keep it from being deleted', async () => {
    const cookie = await seller('category-shop');
    const [first, second] = [(await create('First', 'first')).json, (await create('Second', 'second')).json];
    const { id, category } = (await createProduct(cookie)).json;
    assert.equal(category, null);
    assertError(await put(PRODUCT_STATUS, id, { status: 'published' }, cookie), 409, 'category_required');
    const chosen = await choose(cookie, id, first.id);
    assert.equal(chosen.status, 200, chosen.text);
    assert.deepEqual(chosen.json.category, first);
    assert.equal((await put(PRODUCT_STATUS, id, { status: 'published' }, cookie)).json.status, 'published');

    assertError(await remove(first.id), 409, 'category_in_use');
    assert.deepEqual((await choose(cookie, id, second.id)).json.category, second);
    assert.equal((await remove(first.id)).status, 204);
    await rename(second.id, 'Second, renamed');
    const listed = (await api.call('GET', PRODUCTS, { Cookie: cookie })).json.products[0];
    assert.deepEqual(listed.category, { ...second, name: 'Second, renamed' });

    for (const unknown of [first.id, UNKNOWN, 'x', '']) {
      assertError(await choose(cookie, id, unknown), 422, 'validation_failed', ['category_id']);
      assertError(await createProduct(cookie, { ...DETAILS, category_id: unknown }), 422, 'validation_failed', ['category_id']);
    }
    assertError(await choose(cookie, id, null), 400, 'invalid_json');
    const created = await createProduct(cookie, { ...DETAILS, category_id: second.id });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.json.category.id, second.id);
  });
});

// Stops the shared database, so it runs last.
test('report database outages', async () => {
  await stack.stopDatabase();
  assertError(await list(), 503, 'database_unavailable');
});

test('never logs passwords or tokens', assertCleanLogs);
