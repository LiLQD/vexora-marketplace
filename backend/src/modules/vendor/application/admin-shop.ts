import { AppError } from '../../../shared/errors/app-error.js';
import { isUuid } from '../../../shared/text/uuid.js';

type Shops = { findOwner(shopId: string, signal: AbortSignal): Promise<string | undefined> };

/** Finds the shop an admin wants to act on. Nobody decides about their own shop. */
export async function findOthersShop(
  shops: Shops,
  rawShopId: string,
  adminId: string,
  signal: AbortSignal,
): Promise<{ shopId: string; ownerId: string }> {
  if (!isUuid(rawShopId)) throw shopNotFound();
  const shopId = rawShopId.toLowerCase();
  const ownerId = await shops.findOwner(shopId, signal);
  if (!ownerId) throw shopNotFound();
  if (ownerId === adminId) {
    throw new AppError('conflict', 'own_shop', 'Another admin has to decide about your shop');
  }
  return { shopId, ownerId };
}

export function shopNotFound(): AppError {
  return new AppError('not_found', 'shop_not_found', 'Shop not found');
}

export function shopChanged(): AppError {
  const message = 'The owner changed this shop after you read it; read it again';
  return new AppError('conflict', 'shop_changed', message);
}
