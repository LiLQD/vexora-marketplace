import { Controller, Get } from '@nestjs/common';
import { ManageCategories } from '../../application/manage-categories.js';

/** Needs no login. */
@Controller('api/v1/catalog/categories')
export class CategoryController {
  constructor(private readonly categories: ManageCategories) {}

  @Get()
  async list() {
    return { categories: await this.categories.list(AbortSignal.timeout(2_000)) };
  }
}
