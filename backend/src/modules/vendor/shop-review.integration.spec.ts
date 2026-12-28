import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../app.module.js';
import { createApp } from '../../app.js';
import { loadConfig } from '../../shared/config/config.js';
import { migrateUp } from '../../shared/database/migrate.js';
import { createLogger } from '../../shared/logging/logger.js';
import type { QueuePosition, ShopReview } from './domain/shop-review.js';
import type { ShopStatus } from './domain/shop.js';
import { PostgresShopReviewRepository } from './infrastructure/postgres/postgres-shop-review.repository.js';
import { PostgresShopRepository } from './infrastructure/postgres/postgres-shop.repository.js';

let container: StartedPostgreSqlContainer;
let admin: Pool;
let app: INestApplication<Server>;
let shops: PostgresShopRepository;
let reviews: PostgresShopReviewRepository;

const newApp = (url: string) => {
  const logger = createLogger('info', { write: () => undefined });
  return createApp(AppModule.forRoot(loadConfig({ DATABASE_URL: url }), logger), logger);
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18.1').start();
  const url = container.getConnectionUri();
  admin = new Pool({ connectionString: url });
  // end() resolves before its sockets close, so stopping the container can still fail them.
  admin.on('error', () => undefined);
  await migrateUp(url);
  app = await newApp(url);
  await app.init();
  shops = app.get(PostgresShopRepository, { strict: false });
  reviews = app.get(PostgresShopReviewRepository, { strict: false });
}, 90_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await container?.stop();
});

const soon = () => AbortSignal.timeout(5_000);
const REVIEWER = '11111111-2222-4333-8444-abcdefabcdef';
const DETAILS = { name: 'Lúa Mới', description: 'Bags.\nHats.' };

async function newShop(slug: string): Promise<{ id: string; owner: string }> {
  const owner = randomUUID();
  const shop = await shops.create(owner, { ...DETAILS, slug }, soon());
  if (typeof shop === 'string') throw new Error(shop);
  return { id: shop.id, owner };
}
const review = (shopId: string, version: number, change: Partial<ShopReview> = {}) =>
  reviews.review(
    {
      shopId,
      reviewerId: REVIEWER,
      version: String(version),
      decision: 'approved',
      reason: null,
      requestId: 'request',
      ...change,
    },
    soon(),
  );
const REJECTION = { decision: 'rejected', reason: 'Too vague' } as const;
const edit = (owner: string, name = 'Edited') => shops.update(owner, { name }, soon());
const history = async (shopId: string) =>
  (
    await admin.query('SELECT * FROM vendor.shop_reviews WHERE shop_id = $1 ORDER BY reviewed_at', [
      shopId,
    ])
  ).rows;
const list = (status: ShopStatus, after?: QueuePosition, limit = 100) =>
  reviews.list(status, after, limit, soon());
const isShop = (outcome: unknown) => typeof outcome === 'object';
const rounds = <T>(work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));

beforeEach(async () => {
  await admin.query('TRUNCATE vendor.shops CASCADE');
});

describe('reviews with PostgreSQL', () => {
  it('rejects, takes the shop back after an edit, and then approves it', async () => {
    const { id, owner } = await newShop('journey');
    const rejected = await review(id, 1, REJECTION);
    expect(rejected).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Too vague',
      version: 1,
    });
    expect(await shops.findByOwner(owner, soon())).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Too vague',
    });

    expect(await edit(owner)).toMatchObject({ status: 'pending', rejectionReason: null });
    expect(await review(id, 2)).toMatchObject({ status: 'approved', name: 'Edited', version: 2 });
    expect(await edit(owner, 'Late')).toBe('shop_identity_fixed');
    expect(await shops.findByOwner(owner, soon())).toMatchObject({ name: 'Edited' });

    const common = { shop_id: id, reviewer_id: REVIEWER, request_id: 'request' };
    const text = { slug: 'journey', description: DETAILS.description };
    const reviewed_at = expect.any(Date);
    expect(await history(id)).toEqual([
      { ...common, ...text, ...REJECTION, version: 1, name: DETAILS.name, reviewed_at },
      {
        ...common,
        ...text,
        version: 2,
        decision: 'approved',
        reason: null,
        name: 'Edited',
        reviewed_at,
      },
    ]);
  });

  it('refuses unknown, changed, and already reviewed shops', async () => {
    const { id, owner } = await newShop('refused');
    expect(await reviews.findOwner(id, soon())).toBe(owner);
    expect(await reviews.findOwner(randomUUID(), soon())).toBeUndefined();
    expect(await review(randomUUID(), 1)).toBe('shop_not_found');
    await edit(owner);
    for (const version of ['1', '3', '02', 'x']) {
      expect(await review(id, 0, { version })).toBe('shop_changed');
    }
    expect(await history(id)).toEqual([]);
    expect(isShop(await review(id, 2))).toBe(true);
    expect(await review(id, 2, REJECTION)).toBe('shop_not_pending');
    expect(await history(id)).toHaveLength(1);
  });

  it('changes nothing when the history cannot be written', async () => {
    const { id, owner } = await newShop('rollback');
    await admin.query(
      'ALTER TABLE vendor.shop_reviews ADD CONSTRAINT injected CHECK (false) NOT VALID',
    );
    await expect(review(id, 1)).rejects.toThrow('review shop failed');
    await admin.query('ALTER TABLE vendor.shop_reviews DROP CONSTRAINT injected');
    expect(await shops.findByOwner(owner, soon())).toMatchObject({ status: 'pending' });
  });

  it('never approves a text other than the one that was read', async () => {
    const outcomes = await rounds(async (i) => {
      const { id, owner } = await newShop(`edited-${i}`);
      const work = [() => review(id, 1), () => edit(owner)];
      const results = await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
      const [approval, edited] = i % 2 ? results : results.toReversed();
      const shop = (await shops.findByOwner(owner, soon()))!;
      if (approval === 'shop_changed') {
        expect(shop).toMatchObject({ status: 'pending', name: 'Edited' });
      } else {
        expect(edited).toBe('shop_identity_fixed');
        expect(shop).toMatchObject({ status: 'approved', name: DETAILS.name });
      }
      return approval;
    });
    expect(outcomes).toHaveLength(12);
  });

  it('lets one of two simultaneous decisions count', async () => {
    await rounds(async (i) => {
      const { id } = await newShop(`decided-${i}`);
      const results = await Promise.all([review(id, 1), review(id, 1, REJECTION)]);
      expect(results.filter(isShop)).toHaveLength(1);
      expect(results).toContain('shop_not_pending');
      const [decision, ...rest] = await history(id);
      expect(rest).toEqual([]);
      expect(results.find(isShop)).toMatchObject({ status: decision.decision });
    });
  });
});

describe('the review queue', () => {
  const slugs = (found: { slug: string }[]) => found.map(({ slug }) => slug);

  it('keeps the place of an edited shop, and sends a rejected one to the end', async () => {
    const first = await newShop('first');
    const second = await newShop('second');
    await newShop('third');
    await edit(second.owner);
    expect(slugs(await list('pending'))).toEqual(['first', 'second', 'third']);
    await review(first.id, 1, REJECTION);
    expect(slugs(await list('rejected'))).toEqual(['first']);
    await edit(first.owner);
    expect(slugs(await list('pending'))).toEqual(['second', 'third', 'first']);
    expect(await list('rejected')).toEqual([]);
    expect(await list('approved')).toEqual([]);
  });

  it('pages through shops that applied at the same moment, even if one moves', async () => {
    await admin.query(
      `INSERT INTO vendor.shops (owner_id, name, slug, description, submitted_at, created_at, updated_at)
       SELECT gen_random_uuid(), 'x', 'same-' || n, 'x', '2026-01-01 00:00:00.1236Z', now(), now()
       FROM generate_series(1, 7) AS n`,
    );
    const all = await list('pending');
    const page = await list('pending', undefined, 3);
    expect(page).toEqual(all.slice(0, 3));
    const last = page[2]!;
    await review(last.id, 1, REJECTION);
    await edit(last.ownerId);
    // It waits at the end now. The others are neither skipped nor repeated.
    const rest = await list('pending', last);
    expect(slugs(rest)).toEqual([...slugs(all.slice(3)), last.slug]);
  });
});
