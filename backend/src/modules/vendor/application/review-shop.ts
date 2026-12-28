import { notify } from '../../../shared/email/notify.js';
import { AppError } from '../../../shared/errors/app-error.js';
import { plainTextProblem } from '../../../shared/text/plain-text.js';
import { isUuid } from '../../../shared/text/uuid.js';
import { tidyText } from '../domain/shop.js';
import {
  DECISIONS,
  type ReviewedShop,
  type ShopOwners,
  type ShopReviewNotifier,
  type ShopReviewRepository,
} from '../domain/shop-review.js';

type Input = {
  reviewerId: string;
  shopId: string;
  decision: string;
  /** Shown to the owner. Empty for an approval. */
  reason: string;
  version: string;
  requestId: string;
};

export class ReviewShop {
  constructor(
    private readonly shops: ShopReviewRepository,
    private readonly owners: ShopOwners,
    private readonly notifier: ShopReviewNotifier,
  ) {}

  async execute(
    input: Input,
    signal: AbortSignal,
  ): Promise<{ shop: ReviewedShop; notified: boolean }> {
    const { reviewerId, version, requestId } = input;
    const { decision, reason } = checked(input);
    if (!isUuid(input.shopId)) throw shopNotFound();
    const shopId = input.shopId.toLowerCase();
    const ownerId = await this.shops.findOwner(shopId, signal);
    if (!ownerId) throw shopNotFound();
    if (ownerId === reviewerId) {
      throw new AppError('conflict', 'own_shop', 'Another admin has to review your shop');
    }
    const owner = await this.owners.find(ownerId, signal);
    if (decision === 'approved' && !owner?.active) {
      const message = "The owner's account is suspended or deactivated";
      throw new AppError('conflict', 'owner_not_active', message);
    }

    const review = { shopId, reviewerId, version, decision, reason: reason || null, requestId };
    const shop = await this.shops.review(review, signal);
    if (shop === 'shop_not_found') throw shopNotFound();
    if (shop === 'shop_not_pending') {
      throw new AppError('conflict', 'shop_not_pending', 'This shop is not waiting for review');
    }
    if (shop === 'shop_changed') {
      const message = 'The owner changed this shop after you read it; read it again';
      throw new AppError('conflict', 'shop_changed', message);
    }
    // Someone who cannot log in cannot act on the message either.
    if (!owner?.active) return { shop, notified: true };
    const notified = await notify((limit) =>
      decision === 'approved'
        ? this.notifier.shopApproved(owner.email, shop.name, limit)
        : this.notifier.shopRejected(owner.email, shop.name, reason, limit),
    );
    return { shop, notified };
  }
}

function checked(input: Input) {
  const decision = DECISIONS.find((known) => known === input.decision);
  const reason = tidyText(input.reason);
  const reasonProblem = (): string | undefined => {
    if (decision === 'approved') return reason === '' ? undefined : 'belongs to a rejection only';
    return reason === '' ? 'is required' : plainTextProblem(reason, 500, { lineBreaks: true });
  };
  const problem = decision && reasonProblem();
  if (!decision || problem || input.version === '') {
    const fields = {
      ...(!decision && { decision: `must be one of: ${DECISIONS.join(', ')}` }),
      ...(problem && { reason: problem }),
      ...(input.version === '' && { version: 'is required' }),
    };
    throw new AppError('validation', 'validation_failed', 'Invalid review fields', { fields });
  }
  return { decision, reason };
}

function shopNotFound(): AppError {
  return new AppError('not_found', 'shop_not_found', 'Shop not found');
}
