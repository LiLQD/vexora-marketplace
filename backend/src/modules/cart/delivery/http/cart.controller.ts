import { Controller, Delete, Get, HttpCode, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { ManageCart } from '../../application/manage-cart.js';
import type { Cart } from '../../domain/cart.js';

const soon = () => AbortSignal.timeout(2_000);

/** The cart of the logged-in user. */
@Controller('api/v1/cart')
@UseGuards(SessionGuard)
export class CartController {
  private readonly changesByIp = new RateLimiter(60, 60_000);
  private readonly removalsByIp = new RateLimiter(60, 60_000);

  constructor(private readonly cart: ManageCart) {}

  @Get()
  async view(@CurrentUser() user: User) {
    return present(await this.cart.view(user.id, soon()));
  }

  @Put('items/:productId')
  async setItem(
    @CurrentUser() user: User,
    @Param('productId') productId: string,
    @Req() request: Request,
  ) {
    const message = 'Too many cart changes; retry later';
    this.changesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { quantity } = await readJsonBody(request, {
      fields: [],
      integers: ['quantity'],
      limit: 1024,
      expected: 'Expected one JSON object with a whole number quantity field',
    });
    return present(await this.cart.setItem(user.id, productId, quantity, soon()));
  }

  @Delete('items/:productId')
  @HttpCode(204)
  async removeItem(
    @CurrentUser() user: User,
    @Param('productId') productId: string,
    @Req() request: Request,
  ) {
    this.limitRemovals(request);
    await this.cart.removeItem(user.id, productId, soon());
  }

  @Delete()
  @HttpCode(204)
  async clear(@CurrentUser() user: User, @Req() request: Request) {
    this.limitRemovals(request);
    await this.cart.clear(user.id, soon());
  }

  private limitRemovals(request: Request): void {
    const message = 'Too many cart removals; retry later';
    this.removalsByIp.enforce(request.socket.remoteAddress ?? '', message);
  }
}

const present = ({ shops, unavailable, total }: Cart) => ({
  shops: shops.map(({ shop, items, subtotal }) => ({
    name: shop.name,
    slug: shop.slug,
    items: items.map((item) => ({
      product_id: item.productId,
      name: item.name,
      price: item.price,
      quantity: item.quantity,
      line_total: item.lineTotal,
      status: item.status,
    })),
    subtotal,
  })),
  unavailable_items: unavailable.map(({ productId, name, quantity }) => ({
    product_id: productId,
    name,
    quantity,
    status: 'unavailable',
  })),
  total,
});
