import type { PublicShop } from '../domain/public-shop.js';
import { shopNotFound } from './admin-shop.js';
import type { OpenShops } from './open-shops.js';

export class ViewShop {
  constructor(private readonly shops: OpenShops) {}

  /** Every shop that is not public looks like one that does not exist. */
  async execute(slug: string, signal: AbortSignal): Promise<PublicShop> {
    const shop = await this.shops.findBySlug(slug, signal);
    if (!shop) throw shopNotFound();
    return shop;
  }
}
