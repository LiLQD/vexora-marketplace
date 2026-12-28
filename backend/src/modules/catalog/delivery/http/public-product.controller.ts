import { Controller, Get, Param, Query } from '@nestjs/common';
import { BrowseProducts } from '../../application/browse-products.js';
import type { PublishedProductSummary, WithShop } from '../../domain/public-product.js';

const soon = () => AbortSignal.timeout(2_000);
// A repeated parameter arrives as a list, and is refused like any other unknown value.
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Needs no login. */
@Controller('api/v1/catalog/public/products')
export class PublicProductController {
  constructor(private readonly products: BrowseProducts) {}

  @Get()
  async list(@Query() query: Record<string, unknown>) {
    const { cursor, category, shop } = query;
    const options = {
      ...(cursor !== undefined && { cursor: textOf(cursor) }),
      ...(category !== undefined && { category: textOf(category) }),
      ...(shop !== undefined && { shop: textOf(shop) }),
    };
    const page = await this.products.list(options, soon());
    return { products: page.items.map(present), next_cursor: page.nextCursor };
  }

  @Get(':id')
  async find(@Param('id') id: string) {
    const product = await this.products.find(id, soon());
    return { ...present(product), description: product.description };
  }
}

const present = (product: WithShop<PublishedProductSummary>) => ({
  id: product.id,
  name: product.name,
  price: product.price,
  category: product.category,
  shop: { name: product.shop.name, slug: product.shop.slug },
  in_stock: product.inStock,
  published_at: product.publishedAt,
});
