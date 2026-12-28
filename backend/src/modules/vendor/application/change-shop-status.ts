import { notify } from '../../../shared/email/notify.js';
import { AppError } from '../../../shared/errors/app-error.js';
import { plainTextProblem } from '../../../shared/text/plain-text.js';
import { tidyText } from '../domain/shop.js';
import type { ReviewedShop, ShopOwners } from '../domain/shop-review.js';
import {
  SETTABLE_STATUSES,
  type ShopStatusNotifier,
  type ShopStatusRepository,
} from '../domain/shop-status.js';
import { findOthersShop, shopChanged, shopNotFound } from './admin-shop.js';

type Input = {
  actorId: string;
  shopId: string;
  status: string;
  /** The owner sees why a shop was suspended. */
  reason: string;
  /** Needed to restore a shop, and empty otherwise. */
  version: string;
  requestId: string;
};

export class ChangeShopStatus {
  constructor(
    private readonly shops: ShopStatusRepository,
    private readonly owners: ShopOwners,
    private readonly notifier: ShopStatusNotifier,
  ) {}

  async execute(
    input: Input,
    signal: AbortSignal,
  ): Promise<{ shop: ReviewedShop; notified: boolean }> {
    const { actorId, requestId } = input;
    const { status, reason, version } = checked(input);
    const { shopId, ownerId } = await findOthersShop(this.shops, input.shopId, actorId, signal);
    const change = { shopId, actorId, status, reason, version, requestId };
    const shop = await this.shops.changeStatus(change, signal);
    if (shop === 'shop_not_found') throw shopNotFound();
    if (shop === 'shop_not_approved') {
      throw new AppError('conflict', 'shop_not_approved', 'Only an approved shop can be suspended');
    }
    if (shop === 'shop_not_suspended') {
      throw new AppError('conflict', 'shop_not_suspended', 'This shop is not suspended');
    }
    if (shop === 'shop_changed') throw shopChanged();

    // Finding the address is part of the message: a failure must not look like a failed change.
    const notified = await notify(async (limit) => {
      const owner = await this.owners.find(ownerId, limit);
      if (!owner?.active) return; // Someone who cannot log in cannot act on it either.
      if (status === 'suspended') {
        await this.notifier.shopSuspended(owner.email, shop.name, reason, limit);
      } else {
        await this.notifier.shopRestored(owner.email, shop.name, limit);
      }
    });
    return { shop, notified };
  }
}

function checked(input: Input) {
  const status = SETTABLE_STATUSES.find((known) => known === input.status);
  const reason = tidyText(input.reason);
  const { version } = input;
  const problems = {
    status: status ? undefined : `must be one of: ${SETTABLE_STATUSES.join(', ')}`,
    reason: reason === '' ? 'is required' : plainTextProblem(reason, 500, { lineBreaks: true }),
    version:
      status === 'approved' && version === ''
        ? 'is required'
        : status === 'suspended' && version !== ''
          ? 'is only for restoring a shop'
          : undefined,
  };
  const fields = Object.fromEntries(
    Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  if (!status || Object.keys(fields).length > 0) {
    throw new AppError('validation', 'validation_failed', 'Invalid status fields', { fields });
  }
  return { status, reason, version: version || null };
}
