import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, PASSWORD, UUID_V4, activate, api, assertCleanLogs, assertError, countBy, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const SHOP = '/api/v1/vendor/shop';
const DETAILS = { name: 'Lúa Mới', slug: 'lua-moi', description: 'Handmade bags.\nSince 2020.' };

const apply = (Cookie: string, details: object, headers = {}) => api.post(SHOP, details, { headers: { Cookie, ...headers } });
const update = (Cookie: string, changes: object, headers = {}) => api.patch(SHOP, changes, { headers: { Cookie, ...headers } });
const find = (Cookie: string) => api.call('GET', SHOP, { Cookie });
async function logIn(email: string): Promise<string> {
  await activate(email);
  return sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
}

const unsupported = ['PUT', 'DELETE'];
describeRequestRules({ path: SHOP, field: 'name', limit: 8192, attempts: 10, unsupported, as: 'rules-apply@example.com' });
describeRequestRules({ path: SHOP, method: 'PATCH', field: 'slug', limit: 8192, attempts: 20, unsupported, as: 'rules-update@example.com' });

describe('shop application', () => {
  test('creates a pending shop that its owner can see and correct', async () => {
    const cookie = await logIn('seller@example.com');
    assertError(await find(cookie), 404, 'shop_not_found');
    assertError(await update(cookie, { name: 'Early' }), 404, 'shop_not_found');

    const created = await apply(cookie, { ...DETAILS, name: `  ${DETAILS.name} ` });
    assert.equal(created.status, 201, created.text);
    const { id, created_at, updated_at, ...rest } = created.json;
    assert.match(id, UUID_V4);
    assert.equal(updated_at, created_at);
    assert.deepEqual(rest, { ...DETAILS, status: 'pending', rejection_reason: null, suspension_reason: null, approved_at: null });
    assert.deepEqual((await find(cookie)).json, created.json);
    assertError(await apply(cookie, { ...DETAILS, slug: 'second-shop' }), 409, 'shop_exists');

    const updated = await update(cookie, { slug: 'lua-moi-hcm' });
    assert.equal(updated.status, 200, updated.text);
    assert.ok(updated.json.updated_at > updated_at);
    assert.deepEqual(updated.json, { ...created.json, slug: 'lua-moi-hcm', updated_at: updated.json.updated_at });
    assert.deepEqual((await find(cookie)).json, updated.json);
  });

  test('gives a slug to one shop and keeps shops apart', async () => {
    const [one, two] = await Promise.all([logIn('one@example.com'), logIn('two@example.com')]);
    const replies = await Promise.all([one, two].map((cookie) => apply(cookie, { ...DETAILS, slug: 'wanted' })));
    assert.equal(countBy(replies, 201), 1);
    const refused = replies.findIndex(({ status }) => status !== 201);
    assertError(replies[refused]!, 409, 'slug_taken');

    const [winner, loser] = refused === 0 ? [two, one] : [one, two];
    assert.equal((await apply(loser, { ...DETAILS, slug: 'other' })).status, 201);
    assertError(await update(loser, { slug: 'wanted' }), 409, 'slug_taken');
    assert.equal((await find(winner)).json.slug, 'wanted');
    assert.equal((await find(loser)).json.slug, 'other');
  });

  test('refuses missing sessions, other sites, and invalid details', async () => {
    const cookie = await logIn('careful@example.com');
    for (const reply of [await apply('', DETAILS), await find(''), await update('', DETAILS)]) {
      assertError(reply, 401, 'unauthenticated');
    }
    const crossSite = { 'Sec-Fetch-Site': 'same-site' };
    assertError(await apply(cookie, DETAILS, crossSite), 403, 'cross_origin_request');
    assertError(await update(cookie, DETAILS, crossSite), 403, 'cross_origin_request');

    assertError(await apply(cookie, {}), 422, 'validation_failed', ['description', 'name', 'slug']);
    assertError(await update(cookie, {}), 422, 'validation_failed');
    const invalid = { name: 'a\nb', slug: 'Lua Moi', description: 'x'.repeat(501) };
    assertError(await apply(cookie, invalid), 422, 'validation_failed', ['description', 'name', 'slug']);
    assertError(await apply(cookie, { ...DETAILS, slug: 'admin' }), 422, 'validation_failed', ['slug']);
    assertError(await find(cookie), 404, 'shop_not_found');
  });

  test('accepts the longest texts even when fully escaped', async () => {
    const cookie = await logIn('longest@example.com');
    const [name, description] = [50, 500].map((length) => '\\ud83d\\udd11'.repeat(length));
    const body = `{"name":"${name}","slug":"${'x'.repeat(50)}","description":"${description}"}`;
    const reply = await api.json('POST', SHOP, body, { headers: { Cookie: cookie } });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.json.description, '🔑'.repeat(500));
  });

  // Stops the shared database, so it runs last.
  test('reports database outages', async () => {
    const cookie = await logIn('outage@example.com');
    await stack.stopDatabase();
    for (const reply of [await apply(cookie, DETAILS), await find(cookie), await update(cookie, DETAILS)]) {
      assertError(reply, 503, 'database_unavailable');
    }
  });
});

test('never logs passwords or tokens', assertCleanLogs);
