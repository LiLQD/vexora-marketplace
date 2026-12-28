import { Controller, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { ManageProducts } from '../../application/manage-products.js';
import type { Product, ProductSummary } from '../../domain/product.js';

const soon = () => AbortSignal.timeout(2_000);

/** The products of the logged-in seller. */
@Controller('api/v1/catalog/products')
@UseGuards(SessionGuard)
export class ProductController {
  private readonly creationsByIp = new RateLimiter(30, 60_000);
  private readonly updatesByIp = new RateLimiter(60, 60_000);
  private readonly statusChangesByIp = new RateLimiter(60, 60_000);
  private readonly stockChangesByIp = new RateLimiter(60, 60_000);

  constructor(private readonly products: ManageProducts) {}

  @Post()
  async create(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many new products; retry later';
    this.creationsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readDetails(request);
    return present(await this.products.create(user.id, input, soon()));
  }

  @Get()
  async list(@CurrentUser() user: User, @Query('cursor') cursor: unknown) {
    // A repeated parameter arrives as a list, and is refused like any other unknown value.
    const text = cursor === undefined || typeof cursor === 'string' ? cursor : '';
    const page = await this.products.list(user.id, text, soon());
    return { products: page.items.map(presentSummary), next_cursor: page.nextCursor };
  }

  @Get(':id')
  async find(@CurrentUser() user: User, @Param('id') id: string) {
    return present(await this.products.find(user.id, id, soon()));
  }

  @Patch(':id')
  async update(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    const message = 'Too many product updates; retry later';
    this.updatesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readDetails(request);
    return present(await this.products.update(user.id, id, input, soon()));
  }

  @Put(':id/status')
  async setStatus(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    const message = 'Too many product status changes; retry later';
    this.statusChangesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { status = '' } = await readJsonBody(request, {
      fields: ['status'],
      limit: 1024,
      expected: 'Expected one JSON object with a string status field',
    });
    return present(await this.products.setStatus(user.id, id, status, soon()));
  }

  @Put(':id/stock')
  async setStock(@CurrentUser() user: User, @Param('id') id: string, @Req() request: Request) {
    const message = 'Too many stock changes; retry later';
    this.stockChangesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readJsonBody(request, {
      fields: [],
      integers: ['quantity', 'expected_quantity'],
      limit: 1024,
      expected: 'Expected one JSON object with whole number quantity and expected_quantity fields',
    });
    const change = { quantity: input.quantity, expected: input.expected_quantity };
    return present(await this.products.setQuantity(user.id, id, change, soon()));
  }
}

const readDetails = async (request: Request) => {
  const { category_id: categoryId, ...input } = await readJsonBody(request, {
    fields: ['name', 'description', 'category_id'],
    integers: ['price'],
    limit: 65_536, // Fits the longest texts even when every character is escaped.
    expected:
      'Expected one JSON object with string name, description, and category_id fields and a whole number price',
  });
  return { ...input, ...(categoryId !== undefined && { categoryId }) };
};

const presentSummary = ({ stock, ...product }: ProductSummary) => ({
  id: product.id,
  name: product.name,
  price: product.price,
  status: product.status,
  category: product.category,
  stock: { ...stock, available: stock.quantity - stock.reserved },
  created_at: product.createdAt,
  updated_at: product.updatedAt,
});
const present = (product: Product) => ({
  ...presentSummary(product),
  description: product.description,
});
