import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import { ProductShops } from '../catalog/index.js';
import type { ReviewStatus } from './domain/moderation.js';
import { PostgresModerationRepository } from './infrastructure/postgres/postgres-moderation.repository.js';
import { PostgresReviewRepository } from './infrastructure/postgres/postgres-review.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let reviews: PostgresReviewRepository;
let moderation: PostgresModerationRepository;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const url = container.getConnectionUri();
  admin = new Pool({ connectionString: url });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
  await migrateUp(url);
  const logger = createLogger('info', { write: () => undefined });
  app = await createApp(AppModule.forRoot(loadConfig({ DATABASE_URL: url }), logger), logger);
  await app.init();
  reviews = app.get(PostgresReviewRepository, { strict: false });
  moderation = app.get(PostgresModerationRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const ACTOR = randomUUID();
const content = { rating: 1, text: 'Tệ' };

async function newReview(product: string = randomUUID()) {
  const buyer = randomUUID();
  const saved = await reviews.save(buyer, product, content, soon());
  if (saved === 'review_hidden') throw new Error('A new review is hidden');
  return { id: saved.id, buyer, product };
}
const set = (reviewId: string, status: ReviewStatus, reason = 'Spam') =>
  moderation.changeStatus({ reviewId, actorId: ACTOR, status, reason, requestId: 'r-1' }, soon());
const list = (product: string) => reviews.list(product, undefined, 100, soon());
const old = new Date('2026-01-01T00:00:00Z');

/** Starts the work while another connection holds the review, and lets it finish after the change. */
async function whileLocked<T>(id: string, change: string, work: () => Promise<T>): Promise<T> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE engagement.reviews SET ${change} WHERE id = $1`, [id]);
    const working = work();
    const waiting = async () => {
      const { rowCount } = await admin.query(
        `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'`,
      );
      return rowCount;
    };
    await expect.poll(waiting, { timeout: 4_000 }).toBe(1);
    await client.query('COMMIT');
    return await working;
  } finally {
    client.release(true);
  }
}
const HIDE = `hidden_at = now(), hidden_reason = 'Spam'`;

describe('replies with PostgreSQL', () => {
  it('stay with their review until they are removed', async () => {
    const { id, buyer, product } = await newReview();
    const other = await newReview(product);
    const reply = await reviews.saveReply(id, 'Xin lỗi', soon());
    expect(reply).toMatchObject({ text: 'Xin lỗi', updatedAt: reply!.createdAt });
    expect(await reviews.find(buyer, product, soon())).toMatchObject({ reply });
    const replies = (await list(product)).map((review) => [review.id, review.reply]);
    expect(new Map(replies as [string, unknown][])).toEqual(
      new Map<string, unknown>([
        [id, reply],
        [other.id, null],
      ]),
    );
    const edited = await reviews.save(buyer, product, { rating: 2, text: 'Tạm' }, soon());
    expect(edited).toMatchObject({ rating: 2, reply });
    for (let attempt = 0; attempt < 2; attempt++) await reviews.removeReply(id, soon());
    expect(await reviews.find(buyer, product, soon())).toMatchObject({ rating: 2, reply: null });
  });

  it('keep their first date when edited, and a repeated request is not an edit', async () => {
    const { id, buyer, product } = await newReview();
    await reviews.saveReply(id, 'Một', soon());
    await admin.query(
      'UPDATE engagement.reviews SET replied_at = $2, reply_updated_at = $2, updated_at = $2 WHERE id = $1',
      [id, old],
    );
    const same = await reviews.saveReply(id, 'Một', soon());
    expect(same).toEqual({ text: 'Một', createdAt: old, updatedAt: old });
    const edited = await reviews.saveReply(id, 'Hai', soon());
    expect(edited).toMatchObject({ text: 'Hai', createdAt: old });
    expect(edited!.updatedAt.getTime()).toBeGreaterThan(old.getTime());
    // The review itself was not edited.
    expect(await reviews.find(buyer, product, soon())).toMatchObject({ updatedAt: old });
  });

  it('are only for visible reviews', async () => {
    const { id, buyer, product } = await newReview();
    expect(await reviews.findProductId(id, soon())).toBe(product);
    await reviews.saveReply(id, 'Một', soon());
    await set(id, 'hidden');
    expect(await reviews.findProductId(id, soon())).toBeUndefined();
    expect(await reviews.saveReply(id, 'Hai', soon())).toBeUndefined();
    await reviews.removeReply(id, soon());
    expect(await reviews.find(buyer, product, soon())).toMatchObject({ reply: { text: 'Một' } });
    expect(await reviews.saveReply(randomUUID(), 'x', soon())).toBeUndefined();
    expect(await reviews.findProductId(randomUUID(), soon())).toBeUndefined();
  });
});

describe('hidden reviews with PostgreSQL', () => {
  it('count for nobody but their buyer, until they are restored', async () => {
    const product = randomUUID();
    const { id, buyer } = await newReview(product);
    const good = await reviews.save(randomUUID(), product, { rating: 5, text: '' }, soon());
    const before = await list(product);
    expect(await reviews.summarize(product, soon())).toEqual({ count: 2, average: 3 });

    const hidden = await set(id, 'hidden');
    expect(hidden).toMatchObject({ id, hiddenReason: 'Spam', hiddenAt: expect.any(Date) });
    expect((await list(product)).map((review) => review.id)).toEqual([(good as { id: string }).id]);
    expect(await reviews.summarize(product, soon())).toEqual({ count: 1, average: 5 });
    expect(await reviews.find(buyer, product, soon())).toMatchObject({
      ...content,
      hiddenReason: 'Spam',
    });

    expect(await set(id, 'visible', 'Fine')).toMatchObject({ hiddenReason: null, hiddenAt: null });
    expect(await list(product)).toEqual(before);
    expect(await reviews.summarize(product, soon())).toEqual({ count: 2, average: 3 });
  });

  it('cannot be edited, removed, or posted again', async () => {
    const { id, buyer, product } = await newReview();
    await set(id, 'hidden');
    const edit = { rating: 5, text: 'Khác' };
    expect(await reviews.save(buyer, product, edit, soon())).toBe('review_hidden');
    expect(await reviews.remove(buyer, product, soon())).toBe('review_hidden');
    expect(await reviews.find(buyer, product, soon())).toMatchObject({ id, ...content });
    await set(id, 'visible');
    expect(await reviews.save(buyer, product, edit, soon())).toMatchObject({ id, ...edit });
    expect(await reviews.remove(buyer, product, soon())).toBe('removed');
  });

  it('cannot be changed by requests that waited for the admin', async () => {
    const edited = await newReview();
    const save = () => reviews.save(edited.buyer, edited.product, { rating: 5, text: '' }, soon());
    expect(await whileLocked(edited.id, HIDE, save)).toBe('review_hidden');
    const removed = await newReview();
    const remove = () => reviews.remove(removed.buyer, removed.product, soon());
    expect(await whileLocked(removed.id, HIDE, remove)).toBe('review_hidden');
    const answered = await newReview();
    const reply = () => reviews.saveReply(answered.id, 'x', soon());
    expect(await whileLocked(answered.id, HIDE, reply)).toBeUndefined();
  });

  it('keep what was judged, also when an edit came first', async () => {
    const { id, buyer, product } = await newReview();
    await reviews.saveReply(id, 'Xin lỗi', soon());
    await whileLocked(id, `text = 'Mới', rating = 2`, () => set(id, 'hidden', 'One'));
    await set(id, 'visible', 'Two');
    await reviews.save(buyer, product, { rating: 5, text: 'Khác' }, soon());
    const judged = { rating: 2, text: 'Mới', reply: 'Xin lỗi', actorId: ACTOR };
    const [two, one] = await moderation.history(id, 50, soon());
    expect(two).toMatchObject({ ...judged, status: 'visible', reason: 'Two' });
    expect(one).toMatchObject({ ...judged, status: 'hidden', reason: 'One' });
    expect(await moderation.history(id, 1, soon())).toEqual([two]);
    expect(await moderation.history(randomUUID(), 50, soon())).toEqual([]);

    await reviews.remove(buyer, product, soon());
    expect(await moderation.find(id, soon())).toBeUndefined();
    const { rows } = await admin.query(
      `SELECT buyer_id, product_id, request_id FROM engagement.review_status_changes
       WHERE review_id = $1`,
      [id],
    );
    expect(rows).toEqual(
      Array(2).fill({ buyer_id: buyer, product_id: product, request_id: 'r-1' }),
    );
  });

  it('change once when many admins decide at once', async () => {
    const { id } = await newReview();
    expect(await set(id, 'visible')).toBe('review_not_hidden');
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => set(id, 'hidden')));
    expect(outcomes.filter((outcome) => outcome === 'review_already_hidden')).toHaveLength(9);
    expect(await moderation.history(id, 50, soon())).toHaveLength(1);
    expect(await set(randomUUID(), 'hidden')).toBe('review_not_found');
  });

  it('stay visible when the history cannot be written', async () => {
    const { id } = await newReview();
    await admin.query(
      'ALTER TABLE engagement.review_status_changes ADD CONSTRAINT injected CHECK (false) NOT VALID',
    );
    await expect(set(id, 'hidden')).rejects.toThrow();
    await admin.query('ALTER TABLE engagement.review_status_changes DROP CONSTRAINT injected');
    expect(await moderation.find(id, soon())).toMatchObject({ hiddenAt: null });
  });

  it('are listed in pages, the latest hidden first, also with equal times', async () => {
    await admin.query('DELETE FROM engagement.reviews');
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await newReview()).id);
    await newReview();
    for (const [i, id] of ids.entries()) {
      await admin.query(
        `UPDATE engagement.reviews SET hidden_reason = 'x',
           hidden_at = $2::timestamptz + $3 * interval '1 day' WHERE id = $1`,
        [id, old, Math.floor(i / 3)],
      );
    }
    const all = await moderation.listHidden(undefined, 100, soon());
    const key = (review: { hiddenAt: Date; id: string }) =>
      `${review.hiddenAt.toISOString()} ${review.id}`;
    expect(all.map(({ id }) => id).sort()).toEqual([...ids].sort());
    expect(all.map(key)).toEqual(all.map(key).sort().reverse());
    const paged: typeof all = [];
    let page = await moderation.listHidden(undefined, 2, soon());
    while (page.length > 0) {
      paged.push(...page);
      const { hiddenAt, id } = page.at(-1)!;
      page = await moderation.listHidden({ at: hiddenAt, id }, 2, soon());
    }
    expect(paged).toEqual(all);
  });
});

it('never stores half a reply, or a hidden review without a reason', async () => {
  const { id } = await newReview();
  for (const [change, constraint] of [
    [`reply = 'x'`, 'engagement_reviews_reply_complete'],
    [`reply = 'x', replied_at = now()`, 'engagement_reviews_reply_complete'],
    ['hidden_at = now()', 'engagement_reviews_hidden_reason'],
    [`hidden_reason = 'x'`, 'engagement_reviews_hidden_reason'],
  ]) {
    const update = admin.query(`UPDATE engagement.reviews SET ${change} WHERE id = $1`, [id]);
    await expect(update).rejects.toThrow(constraint);
  }
});

it('finds the shop of a product in every status', async () => {
  const shops = app.get(ProductShops, { strict: false });
  const shop = randomUUID();
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO catalog.products (shop_id, name, description, price, created_at, updated_at)
     VALUES ($1, 'x', 'x', 1000, now(), now()) RETURNING id`,
    [shop],
  );
  expect(await shops.find(rows[0]!.id, soon())).toBe(shop);
  expect(await shops.find(randomUUID(), soon())).toBeUndefined();
});
