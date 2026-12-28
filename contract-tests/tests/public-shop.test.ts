import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, ME, PASSWORD, activate, api, assertCleanLogs, assertError, mail, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const SHOP = '/api/v1/vendor/shop';
const PUBLIC = '/api/v1/vendor/shops/{slug}';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const STATUS = '/api/v1/vendor/admin/shops/{id}/status';
const ACCOUNT = '/api/v1/iam/admin/users/{id}/status';
const ROLES = '/api/v1/iam/admin/users/{id}/roles';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const REASON = 'Bán hàng giả.\nFake goods.';
let admin: { cookie: string; id: string };

async function account(email: string): Promise<{ cookie: string; id: string }> {
  await activate(email);
  const cookie = sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
  return { cookie, id: (await api.call('GET', ME, { Cookie: cookie })).json.id };
}
const asAdmin = (path: string, id: string, body: object, Cookie = admin.cookie, headers = {}) =>
  api.put(path.replace('{id}', id), body, { documentedAs: path, headers: { Cookie, ...headers } });
async function seller(slug: string, decision?: 'approved' | 'rejected') {
  const { cookie, id: userId } = await account(`${slug}@example.com`);
  const details = { name: `Shop ${slug}`, slug, description: 'Bags' };
  const { json } = await api.post(SHOP, details, { headers: { Cookie: cookie } });
  if (decision) {
    const reason = decision === 'rejected' ? { reason: 'Too vague' } : {};
    const reply = await asAdmin(REVIEW, json.id, { decision, version: '1', ...reason });
    assert.equal(reply.status, 200, reply.text);
  }
  return { cookie, userId, id: json.id as string };
}
const view = (slug: string) => api.call('GET', PUBLIC.replace('{slug}', slug), {}, PUBLIC);
const suspend = (id: string) => asAdmin(STATUS, id, { status: 'suspended', reason: REASON });
const restore = (id: string, version: string) => asAdmin(STATUS, id, { status: 'approved', reason: 'Corrected', version });
const edit = (Cookie: string, changes: object) => api.patch(SHOP, changes, { headers: { Cookie } });
const setAccount = async (id: string, status: string) => {
  const reply = await asAdmin(ACCOUNT, id, { status, reason: 'Test', current_password: PASSWORD });
  assert.equal(reply.status, 200, reply.text);
};
const sent = async (email: string, subject: string) => (await mail.sentTo(email)).filter((message) => message.subject === subject);

// Runs first: the other tests need this admin.
test('starts with one admin', async () => {
  admin = await account(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
});

describeRequestRules({
  path: STATUS.replace('{id}', UNKNOWN), documentedAs: STATUS, method: 'PUT', field: 'status', limit: 8192, attempts: 30,
  unsupported: ['GET', 'POST', 'DELETE'], as: 'rules-admin@example.com',
  prepare: async () => {
    const login = await api.post(LOGIN, { email: 'rules-admin@example.com', password: PASSWORD });
    assert.equal((await asAdmin(ROLES, login.json.id, { roles: ['admin'], current_password: PASSWORD })).status, 200);
  },
});

describe('public shop', () => {
  test('shows an approved shop to anyone, without its owner', async () => {
    const { cookie } = await seller('open-shop', 'approved');
    const reply = await view('open-shop');
    assert.equal(reply.status, 200, reply.text);
    const { approved_at, ...rest } = reply.json;
    assert.deepEqual(rest, { name: 'Shop open-shop', slug: 'open-shop', description: 'Bags' });
    assert.equal((await api.call('GET', SHOP, { Cookie: cookie })).json.approved_at, approved_at);

    assert.equal((await edit(cookie, { description: 'Bags and hats' })).status, 200);
    assert.equal((await view('open-shop')).json.description, 'Bags and hats');
    for (const identity of [{ name: 'Vexora Official' }, { slug: 'other-shop' }]) {
      assertError(await edit(cookie, identity), 409, 'shop_identity_fixed');
    }
    assert.equal((await api.send(PUBLIC.replace('{slug}', 'open-shop'), { method: 'POST' })).status, 405);
  });

  test('hides every other shop behind the same answer', async () => {
    await seller('waiting-shop');
    await seller('rejected-shop', 'rejected');
    const { id } = await seller('suspended-shop', 'approved');
    assert.equal((await suspend(id)).status, 200);
    const { userId } = await seller('banned-owner', 'approved');
    await setAccount(userId, 'suspended');

    const slugs = ['waiting-shop', 'rejected-shop', 'suspended-shop', 'banned-owner', 'unknown-shop', 'Open-Shop', 'x', 'a%00b'];
    for (const slug of slugs) {
      const reply = await view(slug);
      assertError(reply, 404, 'shop_not_found');
      assert.equal(reply.json.error.message, 'Shop not found', slug);
    }
  });

  test("follows the owner's account at once", async () => {
    const { userId, cookie } = await seller('follows', 'approved');
    await setAccount(userId, 'suspended');
    assertError(await view('follows'), 404, 'shop_not_found');
    await setAccount(userId, 'active');
    assert.equal((await view('follows')).status, 200);
    assertError(await api.call('GET', SHOP, { Cookie: cookie }), 401, 'unauthenticated');

    const login = await api.post(LOGIN, { email: 'follows@example.com', password: PASSWORD });
    const headers = { Cookie: sessionCookie(login) };
    assert.equal((await api.post('/api/v1/iam/me/deactivation', { current_password: PASSWORD }, { headers })).status, 204);
    assertError(await view('follows'), 404, 'shop_not_found');
  });
});

describe('shop suspension', () => {
  test('suspends, lets the owner correct the shop, and restores what the admin read', async () => {
    const email = 'suspension@example.com';
    const { cookie, id } = await seller('suspension', 'approved');
    const suspended = await suspend(id.toUpperCase());
    assert.equal(suspended.status, 200, suspended.text);
    assert.equal(suspended.json.status, 'suspended');
    assertError(await view('suspension'), 404, 'shop_not_found');
    assert.equal((await api.call('GET', SHOP, { Cookie: cookie })).json.suspension_reason, REASON);
    const [notice, ...more] = await sent(email, 'Your Vexora shop was suspended');
    assert.equal(more.length, 0);
    assert.ok(notice!.text.replaceAll('\r\n', '\n').includes(`Shop suspension\n\nReason:\n${REASON}`), notice!.text);
    assertError(await suspend(id), 409, 'shop_not_approved');

    assert.equal((await edit(cookie, { description: 'Real bags' })).json.status, 'suspended');
    assertError(await restore(id, '1'), 409, 'shop_changed');
    const restored = await restore(id, '2');
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.json.suspension_reason, null);
    assert.equal((await view('suspension')).json.description, 'Real bags');
    assert.equal((await sent(email, 'Your Vexora shop was restored')).length, 1);
    assertError(await restore(id, '2'), 409, 'shop_not_suspended');
  });

  test('refuses ordinary users, other sites, invalid input, and the own shop', async () => {
    const { cookie, id } = await seller('guarded', 'approved');
    const valid = { status: 'suspended', reason: REASON };
    assertError(await asAdmin(STATUS, id, valid, ''), 401, 'unauthenticated');
    assertError(await asAdmin(STATUS, id, valid, cookie), 403, 'admin_required');
    assertError(await asAdmin(STATUS, id, valid, admin.cookie, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    assertError(await asAdmin(STATUS, id, {}), 422, 'validation_failed', ['reason', 'status']);
    assertError(await asAdmin(STATUS, id, { ...valid, version: '1' }), 422, 'validation_failed', ['version']);
    assertError(await asAdmin(STATUS, id, { ...valid, status: 'approved' }), 422, 'validation_failed', ['version']);
    for (const unknown of [UNKNOWN, 'x']) assertError(await suspend(unknown), 404, 'shop_not_found');
    const details = { name: 'Mine', slug: 'mine', description: 'x' };
    const mine = await api.post(SHOP, details, { headers: { Cookie: admin.cookie } });
    assertError(await suspend(mine.json.id), 409, 'own_shop');
    assert.equal((await view('guarded')).status, 200);
  });

  // Stops shared services, so it runs last.
  test('suspends even when the email fails, and reports database outages', async () => {
    const { id } = await seller('outage', 'approved');
    await stack.stopMail();
    assert.equal((await suspend(id)).status, 200);
    assertError(await view('outage'), 404, 'shop_not_found');
    assert.ok(stack.logs.includes('Shop status notification could not be sent'));
    await stack.stopDatabase();
    assertError(await view('outage'), 503, 'database_unavailable');
    assertError(await restore(id, '1'), 503, 'database_unavailable');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
