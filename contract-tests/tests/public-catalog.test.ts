import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  LOGIN, ME, PASSWORD, activate, api, assertCleanLogs, assertError, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const PUBLIC = '/api/v1/catalog/public/products';
const PUBLIC_PRODUCT = '/api/v1/catalog/public/products/{id}';
const CATEGORIES = '/api/v1/catalog/admin/categories';
const PRODUCTS = '/api/v1/catalog/products';
const PRODUCT = '/api/v1/catalog/products/{id}';
const STATUS = '/api/v1/catalog/products/{id}/status';
const STOCK = '/api/v1/catalog/products/{id}/stock';
const SHOP = '/api/v1/vendor/shop';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const SHOP_STATUS = '/api/v1/vendor/admin/shops/{id}/status';
const ACCOUNT = '/api/v1/iam/admin/users/{id}/status';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const DETAILS = { name: 'Túi vải', description: 'Handmade.\nCotton.', price: 150_000 };
let admin: string;
let bags: { id: string; name: string; slug: string };
let hats: typeof bags;

async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}
async function put(path: string, id: string, body: object, Cookie = admin) {
  const reply = await api.put(path.replace('{id}', id), body, { documentedAs: path, headers: { Cookie } });
  assert.equal(reply.status, 200, reply.text);
}
async function seller(slug: string) {
  const cookie = await logIn(`${slug}@example.com`);
  const userId = (await api.call('GET', ME, { Cookie: cookie })).json.id as string;
  const { json } = await api.post(SHOP, { name: `Shop ${slug}`, slug, description: 'x' }, { headers: { Cookie: cookie } });
  await put(REVIEW, json.id, { decision: 'approved', version: '1' });
  return { cookie, userId, shopId: json.id as string };
}
async function publish(cookie: string, name = DETAILS.name, category = bags) {
  const created = await api.post(PRODUCTS, { ...DETAILS, name, category_id: category.id }, { headers: { Cookie: cookie } });
  assert.equal(created.status, 201, created.text);
  await put(STATUS, created.json.id, { status: 'published' }, cookie);
  return created.json.id as string;
}
const list = (query = '') => api.call('GET', PUBLIC + query, {}, PUBLIC);
const view = (id: string) => api.call('GET', PUBLIC_PRODUCT.replace('{id}', id), {}, PUBLIC_PRODUCT);
const names = async (query: string) => {
  const reply = await list(query);
  assert.equal(reply.status, 200, reply.text);
  return reply.json.products.map(({ name }: { name: string }) => name);
};

// Runs first: the other tests need this admin and these categories.
test('starts with an admin, two categories, and no products', async () => {
  admin = await logIn(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  const create = (name: string, slug: string) => api.post(CATEGORIES, { name, slug }, { headers: { Cookie: admin } });
  bags = (await create('Túi', 'bags')).json;
  hats = (await create('Mũ', 'hats')).json;
  assert.deepEqual((await list()).json, { products: [], next_cursor: null });
});

describe('public catalog', () => {
  test('shows published products without private details', async () => {
    const { cookie } = await seller('visible');
    const id = await publish(cookie);
    const reply = await view(id.toUpperCase());
    assert.equal(reply.status, 200, reply.text);
    const { published_at, ...rest } = reply.json;
    assert.ok(Math.abs(Date.now() - Date.parse(published_at)) < 60_000, published_at);
    assert.deepEqual(rest, { id, ...DETAILS, category: bags, shop: { name: 'Shop visible', slug: 'visible' }, in_stock: false });

    await put(STOCK, id, { quantity: 7, expected_quantity: 0 }, cookie);
    const { description, ...summary } = (await view(id)).json;
    assert.equal(summary.in_stock, true);
    assert.equal(description, DETAILS.description);
    assert.deepEqual((await list('?shop=visible')).json, { products: [summary], next_cursor: null });

    const edit = await api.patch(PRODUCT.replace('{id}', id), { price: 99_000 }, { documentedAs: PRODUCT, headers: { Cookie: cookie } });
    assert.equal(edit.status, 200, edit.text);
    assert.equal((await view(id)).json.price, 99_000);
    for (const path of [PUBLIC, PUBLIC_PRODUCT.replace('{id}', id)]) {
      assert.equal((await api.send(path, { method: 'POST' })).status, 405);
    }
  });

  test('hides drafts, and everything of a closed shop or account at once', async () => {
    const { cookie, userId, shopId } = await seller('closing');
    const [id, draft] = [await publish(cookie, 'Closing'), await publish(cookie, 'Draft')];
    await put(STATUS, draft, { status: 'draft' }, cookie);
    const isVisible = async (visible: boolean) => {
      assert.equal((await names('?category=bags')).includes('Closing'), visible);
      const reply = await view(id);
      if (visible) assert.equal(reply.status, 200, reply.text);
      else {
        assertError(reply, 404, 'product_not_found');
        assertError(await list('?shop=closing'), 404, 'shop_not_found');
      }
    };
    await isVisible(true);
    assert.deepEqual(await names('?shop=closing'), ['Closing']);

    await put(SHOP_STATUS, shopId, { status: 'suspended', reason: 'Test' });
    await isVisible(false);
    await put(SHOP_STATUS, shopId, { status: 'approved', reason: 'Test', version: '1' });
    await isVisible(true);
    await put(ACCOUNT, userId, { status: 'suspended', reason: 'Test', current_password: PASSWORD });
    await isVisible(false);
    await put(ACCOUNT, userId, { status: 'active', reason: 'Test', current_password: PASSWORD });
    await isVisible(true);

    for (const missing of [draft, UNKNOWN, 'x', 'a%00b']) {
      const reply = await view(missing);
      assertError(reply, 404, 'product_not_found');
      assert.equal(reply.json.error.message, 'Product not found');
    }
  });

  test('filters by shop and category, and refuses unknown ones', async () => {
    const [one, two] = [await seller('filter-one'), await seller('filter-two')];
    await publish(one.cookie, 'One bag');
    await publish(one.cookie, 'One hat', hats);
    await publish(two.cookie, 'Two hat', hats);
    assert.deepEqual(await names('?shop=filter-one'), ['One hat', 'One bag']);
    assert.deepEqual(await names('?category=hats'), ['Two hat', 'One hat']);
    assert.deepEqual(await names('?category=hats&shop=filter-one'), ['One hat']);
    assert.deepEqual(await names('?category=bags&shop=filter-two'), []);

    for (const category of ['unknown', '', 'Hats', 'a%00b', 'hats&category=bags']) {
      assertError(await list(`?category=${category}`), 404, 'category_not_found');
    }
    for (const shop of ['unknown', '', 'Filter-One', 'filter-one&shop=filter-two']) {
      assertError(await list(`?shop=${shop}`), 404, 'shop_not_found');
    }
    for (const cursor of ['x', '']) {
      assertError(await list(`?cursor=${cursor}`), 422, 'validation_failed', ['cursor']);
    }
  });

  test('continues past the products of a closed shop', async () => {
    const [open, closed] = [await seller('paging-open'), await seller('paging-closed')];
    const expected: string[] = [];
    for (let i = 0; i < 22; i++) {
      expected.unshift(`Open ${i}`);
      await publish(open.cookie, `Open ${i}`, hats);
      if (i % 3 === 0) await publish(closed.cookie, `Closed ${i}`, hats);
    }
    await put(SHOP_STATUS, closed.shopId, { status: 'suspended', reason: 'Test' });
    const seen: string[] = [];
    let query = '?category=hats';
    for (let pages = 0; ; pages++) {
      assert.ok(pages < 10);
      const { products, next_cursor } = (await list(query)).json;
      assert.ok(products.length <= 20);
      seen.push(...products.map(({ name }: { name: string }) => name));
      if (next_cursor === null) break;
      query = `?category=hats&cursor=${next_cursor}`;
    }
    assert.deepEqual(seen.filter((name) => /^(Open|Closed) /.test(name)), expected);
    assert.equal(new Set(seen).size, seen.length);
  });

  // Stops the shared database, so it runs last.
  test('reports database outages', async () => {
    await stack.stopDatabase();
    for (const reply of [await list(), await list('?shop=visible'), await view(UNKNOWN)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords or tokens', assertCleanLogs);
