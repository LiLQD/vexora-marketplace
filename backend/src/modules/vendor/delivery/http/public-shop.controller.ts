import { Controller, Get, Param } from '@nestjs/common';
import { ViewShop } from '../../application/view-shop.js';

const TIME_LIMIT_MS = 2_000;

/** Needs no login. */
@Controller('api/v1/vendor/shops')
export class PublicShopController {
  constructor(private readonly viewShop: ViewShop) {}

  @Get(':slug')
  async view(@Param('slug') slug: string) {
    const shop = await this.viewShop.execute(slug, AbortSignal.timeout(TIME_LIMIT_MS));
    const { name, description, approvedAt } = shop;
    return { name, slug: shop.slug, description, approved_at: approvedAt };
  }
}
