import { Controller, Get, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { CurrentUser, SessionGuard, type User } from '../../../iam/index.js';
import { ManageOwnShop } from '../../application/manage-own-shop.js';
import { presentShop } from './shop.presenter.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/vendor/shop')
@UseGuards(SessionGuard)
export class OwnShopController {
  private readonly applicationsByIp = new RateLimiter(10, 60_000);
  private readonly updatesByIp = new RateLimiter(20, 60_000);

  constructor(private readonly shops: ManageOwnShop) {}

  @Post()
  async apply(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many shop applications; retry later';
    this.applicationsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readDetails(request);
    return presentShop(await this.shops.apply(user.id, input, AbortSignal.timeout(TIME_LIMIT_MS)));
  }

  @Get()
  async find(@CurrentUser() user: User) {
    return presentShop(await this.shops.find(user.id, AbortSignal.timeout(TIME_LIMIT_MS)));
  }

  @Patch()
  async update(@CurrentUser() user: User, @Req() request: Request) {
    const message = 'Too many shop updates; retry later';
    this.updatesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const input = await readDetails(request);
    return presentShop(await this.shops.update(user.id, input, AbortSignal.timeout(TIME_LIMIT_MS)));
  }
}

const readDetails = (request: Request) =>
  readJsonBody(request, {
    fields: ['name', 'slug', 'description'],
    limit: 8192, // Fits the longest texts even when every character is escaped.
    expected: 'Expected one JSON object with string name, slug, and description fields',
  });
