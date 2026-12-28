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
import type { ShopStatusChange } from './domain/shop-status.js';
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
const ADMIN = '11111111-2222-4333-8444-abcdefabcdef';
const DETAILS = { name: 'Lúa Mới', description: 'Bags.\nHats.' };

async function newShop(slug: string): Promise<{ id: string; owner: string }> {
  const owner = randomUUID();
  const shop = await shops.create(owner, { ...DETAILS, slug }, soon());
  if (typeof shop === 'string') throw new Error(shop);
  return { id: shop.id, owner };
}
const review = (shopId: string, decision: 'approved' | 'rejected') => {
  const reason = decision === 'rejected' ? 'Too vague' : null;
  const actor = { reviewerId: ADMIN, version: '1', requestId: 'request' };
  return reviews.review({ shopId, decision, reason, ...actor }, soon());
};
async function approvedShop(slug: string) {
  const shop = await newShop(slug);
  expect(await review(shop.id, 'approved')).toMatchObject({ status: 'approved' });
  return shop;
}
const change = (shopId: string, input: Partial<ShopStatusChange> = {}) =>
  reviews.changeStatus(
    {
      shopId,
      actorId: ADMIN,
      status: 'suspended',
      reason: 'Fake goods',
      version: null,
      requestId: 'request',
      ...input,
    },
    soon(),
  );
const restore = (shopId: string, version: number) =>
  change(shopId, { status: 'approved', reason: 'Corrected', version: String(version) });
const describeAs = (owner: string, description: string) =>
  shops.update(owner, { description }, soon());
const isPublic = async (slug: string) => (await shops.findApproved(slug, soon())) !== undefined;
const history = async (shopId: string) =>
  (
    await admin.query(
      `SELECT actor_id, status, reason, version, description, request_id
       FROM vendor.shop_status_changes WHERE shop_id = $1 ORDER BY changed_at`,
      [shopId],
    )
  ).rows;
const isShop = (outcome: unknown) => typeof outcome === 'object';
const rounds = <T>(work: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: 12 }, (_, i) => work(i)));

beforeEach(async () => {
  await admin.query('TRUNCATE vendor.shops CASCADE');
});

describe('approved shops with PostgreSQL', () => {
  it('finds a shop by its slug only while it is approved', async () => {
    const { id, owner } = await newShop('visible');
    expect(await isPublic('visible')).toBe(false);
    await review(id, 'approved');
    const { approvedAt } = (await shops.findByOwner(owner, soon()))!;
    expect(approvedAt).toBeInstanceOf(Date);
    const shop = { ...DETAILS, id, slug: 'visible', approvedAt };
    const other = await newShop('waiting');
    const findMany = () => shops.findManyApproved([id, other.id], soon());
    expect(await findMany()).toEqual([{ ownerId: owner, shop }]);
    expect(await shops.findApproved('visible', soon())).toEqual({ ownerId: owner, shop });
    expect(await isPublic('unknown')).toBe(false);

    await change(id);
    expect(await isPublic('visible')).toBe(false);
    expect(await findMany()).toEqual([]);
    await restore(id, 1);
    // Restoring is not a new approval.
    expect(await shops.findApproved('visible', soon())).toEqual({ ownerId: owner, shop });

    const rejected = await newShop('rejected');
    await review(rejected.id, 'rejected');
    expect(await isPublic('rejected')).toBe(false);
  });

  it('changes the description at once, and never the name or slug', async () => {
    const { id, owner } = await approvedShop('fixed');
    for (const suspended of [false, true]) {
      if (suspended) await change(id);
      for (const identity of [{ name: 'Vexora Official' }, { slug: 'official-shop' }]) {
        const update = shops.update(owner, { ...identity, description: 'Sneaky' }, soon());
        expect(await update).toBe('shop_identity_fixed');
      }
      const same = { name: DETAILS.name, slug: 'fixed', description: `New ${suspended}` };
      expect(await shops.update(owner, same, soon())).toMatchObject(same);
    }
    expect(await shops.findByOwner(owner, soon())).toMatchObject({ status: 'suspended' });
  });
});

describe('suspensions with PostgreSQL', () => {
  it('suspends, restores the version that was read, and keeps the history', async () => {
    const { id, owner } = await approvedShop('history');
    expect(await restore(id, 1)).toBe('shop_not_suspended');
    expect(await change(id)).toMatchObject({ status: 'suspended', suspensionReason: 'Fake goods' });
    expect(await change(id)).toBe('shop_not_approved');
    await describeAs(owner, 'Real bags');
    expect(await restore(id, 1)).toBe('shop_changed');
    expect(await restore(id, 2)).toMatchObject({ status: 'approved', suspensionReason: null });

    const common = { actor_id: ADMIN, request_id: 'request' };
    expect(await history(id)).toEqual([
      {
        ...common,
        status: 'suspended',
        reason: 'Fake goods',
        version: 1,
        description: DETAILS.description,
      },
      {
        ...common,
        status: 'approved',
        reason: 'Corrected',
        version: 2,
        description: 'Real bags',
      },
    ]);
  });

  it('refuses unknown shops and shops that were never approved', async () => {
    expect(await change(randomUUID())).toBe('shop_not_found');
    const { id } = await newShop('waiting');
    for (const rejected of [false, true]) {
      if (rejected) await review(id, 'rejected');
      expect(await change(id)).toBe('shop_not_approved');
      expect(await restore(id, 1)).toBe('shop_not_suspended');
    }
    expect(await history(id)).toEqual([]);
  });

  it('changes nothing when the history cannot be written', async () => {
    const { id } = await approvedShop('rollback');
    await admin.query(
      'ALTER TABLE vendor.shop_status_changes ADD CONSTRAINT injected CHECK (false) NOT VALID',
    );
    await expect(change(id)).rejects.toThrow('change shop status failed');
    await admin.query('ALTER TABLE vendor.shop_status_changes DROP CONSTRAINT injected');
    expect(await isPublic('rollback')).toBe(true);
  });

  it('never restores a text other than the one that was read', async () => {
    await rounds(async (i) => {
      const { id, owner } = await approvedShop(`restored-${i}`);
      await change(id);
      const work = [() => restore(id, 1), () => describeAs(owner, 'Edited')];
      const results = await Promise.all((i % 2 ? work : work.toReversed()).map((start) => start()));
      const restored = i % 2 ? results[0] : results[1];
      // The edit always succeeds: before the check it blocks the restoration, after it it is live.
      if (restored === 'shop_changed') expect(await isPublic(`restored-${i}`)).toBe(false);
      else expect(restored).toMatchObject({ description: DETAILS.description });
      expect(await shops.findByOwner(owner, soon())).toMatchObject({ description: 'Edited' });
    });
  });

  it('cannot be dodged by editing, and counts one of two simultaneous decisions', async () => {
    await rounds(async (i) => {
      const { id, owner } = await approvedShop(`dodge-${i}`);
      const [first, , second] = await Promise.all([
        change(id),
        describeAs(owner, 'Edited'),
        change(id),
      ]);
      expect([first, second].filter(isShop)).toHaveLength(1);
      expect([first, second]).toContain('shop_not_approved');
      expect(await isPublic(`dodge-${i}`)).toBe(false);
      expect(await history(id)).toHaveLength(1);
    });
  });
});
