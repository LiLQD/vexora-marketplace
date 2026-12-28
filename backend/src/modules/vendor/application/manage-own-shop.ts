import { AppError } from '../../../shared/errors/app-error.js';
import {
  cleanDetails,
  detailProblems,
  type Shop,
  type ShopDetails,
  type ShopRepository,
} from '../domain/shop.js';

/** What a user can do with the one shop they may have. */
export class ManageOwnShop {
  constructor(private readonly shops: ShopRepository) {}

  /** The shop waits for review. Missing fields are refused like empty ones. */
  async apply(ownerId: string, input: Partial<ShopDetails>, signal: AbortSignal): Promise<Shop> {
    const details = checked({ name: '', slug: '', description: '', ...input });
    const outcome = await this.shops.create(ownerId, details, signal);
    if (outcome === 'shop_exists') {
      throw new AppError('conflict', 'shop_exists', 'You already have a shop');
    }
    if (outcome === 'slug_taken') throw slugTaken();
    return outcome;
  }

  async find(ownerId: string, signal: AbortSignal): Promise<Shop> {
    const shop = await this.shops.findByOwner(ownerId, signal);
    if (!shop) throw shopNotFound();
    return shop;
  }

  /** Sends a rejected shop back for review. Changes to an approved one are public at once. */
  async update(ownerId: string, input: Partial<ShopDetails>, signal: AbortSignal): Promise<Shop> {
    const changes = checked(input);
    if (Object.keys(changes).length === 0) {
      const message = 'Give a name, slug, or description to change';
      throw new AppError('validation', 'validation_failed', message);
    }
    const outcome = await this.shops.update(ownerId, changes, signal);
    if (outcome === 'shop_not_found') throw shopNotFound();
    if (outcome === 'shop_identity_fixed') {
      const message = 'The name and slug cannot change after approval';
      throw new AppError('conflict', 'shop_identity_fixed', message);
    }
    if (outcome === 'slug_taken') throw slugTaken();
    return outcome;
  }
}

function checked<T extends Partial<ShopDetails>>(input: T): T {
  const details = cleanDetails(input);
  const fields = detailProblems(details);
  if (Object.keys(fields).length > 0) {
    throw new AppError('validation', 'validation_failed', 'Invalid shop fields', { fields });
  }
  return details;
}

function shopNotFound(): AppError {
  return new AppError('not_found', 'shop_not_found', 'You do not have a shop');
}

function slugTaken(): AppError {
  return new AppError('conflict', 'slug_taken', 'Another shop already uses this slug');
}
