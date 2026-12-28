import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeRequestRules } from '../support/request-rules.ts';
import {
  LOGIN, ME, PASSWORD, activate, api, assertCleanLogs, assertError, countBy, mail, sessionCookie, stack, useStack,
} from '../support/suite.ts';

useStack();

const SHOP = '/api/v1/vendor/shop';
const SHOPS = '/api/v1/vendor/admin/shops';
const REVIEW = '/api/v1/vendor/admin/shops/{id}/review';
const ROLES = '/api/v1/iam/admin/users/{id}/roles';
const STATUS = '/api/v1/iam/admin/users/{id}/status';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const ADMIN = 'admin@example.com';
const APPROVED = 'Your Vexora shop was approved';
const REJECTED = 'Your Vexora shop was rejected';
const REASON = 'Mô tả quá ngắn.\nPlease add details.';
let admin: { cookie: string; id: string };

async function account(email: string): Promise<{ cookie: string; id: string }> {
  await activate(email);
  const cookie = sessionCookie(await api.post(LOGIN, { email, password: PASSWORD }));
  return { cookie, id: (await api.call('GET', ME, { Cookie: cookie })).json.id };
}
async function seller(name: string) {
  const { cookie, id: userId } = await account(`${name}@example.com`);
  const reply = await api.post(SHOP, { name: `Shop ${name}`, slug: name, description: 'Bags' }, { headers: { Cookie: cookie } });
  assert.equal(reply.status, 201, reply.text);
  return { cookie, userId, id: reply.json.id as string };
}
const list = (query = '', Cookie = admin.cookie) => api.call('GET', SHOPS + query, { Cookie }, SHOPS);
const review = (id: string, body: object, Cookie = admin.cookie, headers = {}) =>
  api.put(REVIEW.replace('{id}', id), body, { documentedAs: REVIEW, headers: { Cookie, ...headers } });
const approve = (id: string, version = '1') => review(id, { decision: 'approved', version });
const reject = (id: string, version = '1') => review(id, { decision: 'rejected', version, reason: REASON });
const own = async (Cookie: string) => (await api.call('GET', SHOP, { Cookie })).json;
const edit = (Cookie: string, name: string) => api.patch(SHOP, { name }, { headers: { Cookie } });
const asAdmin = (path: string, id: string, body: object) =>
  api.put(path.replace('{id}', id), { ...body, current_password: PASSWORD }, { documentedAs: path, headers: { Cookie: admin.cookie } });
const sent = async (email: string, subject: string) => (await mail.sentTo(email)).filter((message) => message.subject === subject);

// Runs first: the other tests need this admin.
test('starts with one admin', async () => {
  admin = await account(ADMIN);
  const { ok, output } = await stack.firstAdmin(ADMIN);
  assert.ok(ok, output);
  assert.deepEqual((await list()).json, { shops: [], next_cursor: null });
});

describeRequestRules({
  path: REVIEW.replace('{id}', UNKNOWN), documentedAs: REVIEW, method: 'PUT', field: 'decision', limit: 8192, attempts: 30,
  unsupported: ['GET', 'POST', 'DELETE'], as: 'rules-admin@example.com',
  prepare: async () => {
    const login = await api.post(LOGIN, { email: 'rules-admin@example.com', password: PASSWORD });
    assert.equal((await asAdmin(ROLES, login.json.id, { roles: ['admin'] })).status, 200);
  },
});

describe('shop review', () => {
  test('rejects with a reason, takes the shop back after an edit, and approves it', async () => {
    const email = 'journey@example.com';
    const { cookie, userId, id } = await seller('journey');
    const [listed] = (await list()).json.shops;
    assert.deepEqual(listed, { ...(await own(cookie)), owner_id: userId, version: '1', submitted_at: listed.submitted_at });

    const rejected = await reject(id.toUpperCase());
    assert.equal(rejected.status, 200, rejected.text);
    assert.deepEqual(rejected.json, { ...listed, status: 'rejected', rejection_reason: REASON, updated_at: rejected.json.updated_at });
    assert.equal((await own(cookie)).rejection_reason, REASON);
    const [notice, ...more] = await sent(email, REJECTED);
    assert.equal(more.length, 0);
    assert.ok(notice!.text.replaceAll('\r\n', '\n').includes(`Shop journey\n\nReason:\n${REASON}`), notice!.text);
    assert.deepEqual((await list()).json.shops, []);
    assert.equal((await list('?status=rejected')).json.shops.length, 1);

    const edited = await edit(cookie, 'Better shop');
    assert.equal(edited.json.status, 'pending');
    assert.equal(edited.json.rejection_reason, null);
    assertError(await approve(id, '1'), 409, 'shop_changed');
    const approved = await approve(id, '2');
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.status, 'approved');
    assert.ok((await sent(email, APPROVED))[0]!.text.includes('Better shop'));

    assertError(await edit(cookie, 'Too late'), 409, 'shop_identity_fixed');
    assertError(await reject(id, '2'), 409, 'shop_not_pending');
    assert.equal((await own(cookie)).name, 'Better shop');
  });

  test('counts one of two simultaneous decisions', async () => {
    const { id } = await seller('contested');
    const replies = await Promise.all([approve(id), reject(id)]);
    assert.equal(countBy(replies, 200), 1);
    assertError(replies.find(({ status }) => status !== 200)!, 409, 'shop_not_pending');
    const messages = await Promise.all([APPROVED, REJECTED].map((subject) => sent('contested@example.com', subject)));
    assert.equal(messages.flat().length, 1);
  });

  test('refuses ordinary users, other sites, invalid input, and unknown shops', async () => {
    const { cookie, id } = await seller('ordinary');
    const valid = { decision: 'approved', version: '1' };
    assertError(await list('', ''), 401, 'unauthenticated');
    assertError(await list('', cookie), 403, 'admin_required');
    assertError(await review(id, valid, ''), 401, 'unauthenticated');
    assertError(await review(id, valid, cookie), 403, 'admin_required');
    assertError(await review(id, valid, admin.cookie, { 'Sec-Fetch-Site': 'same-site' }), 403, 'cross_origin_request');
    assertError(await review(id, {}), 422, 'validation_failed', ['decision', 'version']);
    assertError(await review(id, { decision: 'rejected', version: '1' }), 422, 'validation_failed', ['reason']);
    assertError(await review(id, { ...valid, reason: 'Nice' }), 422, 'validation_failed', ['reason']);
    for (const unknown of [UNKNOWN, 'x']) assertError(await approve(unknown), 404, 'shop_not_found');
    assertError(await list('?status=closed&cursor=x'), 422, 'validation_failed', ['cursor', 'status']);
    assertError(await list('?status=pending&status=approved'), 422, 'validation_failed', ['status']);
    assert.equal((await own(cookie)).status, 'pending');
  });

  test("refuses the admin's own shop and inactive owners", async () => {
    const mine = await api.post(SHOP, { name: 'Mine', slug: 'mine', description: 'x' }, { headers: { Cookie: admin.cookie } });
    for (const decide of [approve, reject]) assertError(await decide(mine.json.id), 409, 'own_shop');

    const { userId, id } = await seller('inactive');
    assert.equal((await asAdmin(STATUS, userId, { status: 'suspended', reason: 'Fraud' })).status, 200);
    assertError(await approve(id), 409, 'owner_not_active');
    assert.equal((await reject(id)).status, 200);
    assert.deepEqual(await sent('inactive@example.com', REJECTED), []);
  });

  test('pages through the queue in order', async () => {
    // The shops left by earlier tests come first, so count from there.
    const before = (await list()).json.shops.length;
    const missing = 21 - before;
    const slugs: string[] = [];
    for (let i = 0; i < missing; i++) {
      await seller(`queue-${i}`);
      slugs.push(`queue-${i}`);
    }
    const page = (await list()).json;
    assert.equal(page.shops.length, 20);
    const rest = (await list(`?status=pending&cursor=${page.next_cursor}`)).json;
    assert.equal(rest.next_cursor, null);
    const all = [...page.shops, ...rest.shops].map(({ slug }) => slug);
    assert.deepEqual(all.slice(before), slugs);
  });

  // Stops shared services, so it runs last.
  test('approves even when the email fails, and reports database outages', async () => {
    const { cookie, id } = await seller('outage');
    await stack.stopMail();
    assert.equal((await approve(id)).status, 200);
    assert.equal((await own(cookie)).status, 'approved');
    assert.ok(stack.logs.includes('Shop review notification could not be sent'));
    await stack.stopDatabase();
    assertError(await list(), 503, 'database_unavailable');
    assertError(await approve(id), 503, 'database_unavailable');
  });
});

test('never logs passwords or tokens', assertCleanLogs);
