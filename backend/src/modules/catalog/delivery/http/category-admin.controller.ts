import { Controller, Delete, HttpCode, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { AdminGuard } from '../../../iam/index.js';
import { ManageCategories } from '../../application/manage-categories.js';

const BODY_LIMIT = 1024; // Fits the longest name even when every character is escaped.
const soon = () => AbortSignal.timeout(2_000);

@Controller('api/v1/catalog/admin/categories')
@UseGuards(AdminGuard)
export class CategoryAdminController {
  private readonly creationsByIp = new RateLimiter(30, 60_000);
  private readonly renamesByIp = new RateLimiter(30, 60_000);
  private readonly deletionsByIp = new RateLimiter(30, 60_000);

  constructor(private readonly categories: ManageCategories) {}

  @Post()
  async create(@Req() request: Request) {
    const message = 'Too many new categories; retry later';
    this.creationsByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { name = '', slug = '' } = await readJsonBody(request, {
      fields: ['name', 'slug'],
      limit: BODY_LIMIT,
      expected: 'Expected one JSON object with string name and slug fields',
    });
    return this.categories.create({ name, slug }, soon());
  }

  @Patch(':id')
  async rename(@Param('id') id: string, @Req() request: Request) {
    const message = 'Too many category changes; retry later';
    this.renamesByIp.enforce(request.socket.remoteAddress ?? '', message);
    const { name = '' } = await readJsonBody(request, {
      fields: ['name'],
      limit: BODY_LIMIT,
      expected: 'Expected one JSON object with a string name field',
    });
    return this.categories.rename(id, name, soon());
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@Param('id') id: string, @Req() request: Request) {
    const message = 'Too many deleted categories; retry later';
    this.deletionsByIp.enforce(request.socket.remoteAddress ?? '', message);
    await this.categories.delete(id, soon());
  }
}
