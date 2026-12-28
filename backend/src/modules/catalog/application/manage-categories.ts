import { AppError } from '../../../shared/errors/app-error.js';
import { slugProblem } from '../../../shared/text/slug.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  type Category,
  type CategoryDetails,
  categoryNameProblem,
  type CategoryRepository,
  cleanName,
} from '../domain/category.js';

/** Callers must make sure that only admins change categories. */
export class ManageCategories {
  constructor(private readonly categories: CategoryRepository) {}

  async list(signal: AbortSignal): Promise<Category[]> {
    return this.categories.list(signal);
  }

  async create(input: CategoryDetails, signal: AbortSignal): Promise<Category> {
    const details = { name: cleanName(input.name), slug: input.slug };
    refuse({ name: categoryNameProblem(details.name), slug: slugProblem(details.slug) });
    const outcome = await this.categories.create(details, signal);
    if (outcome === 'name_taken') throw nameTaken();
    if (outcome === 'slug_taken') {
      throw new AppError('conflict', 'slug_taken', 'Another category has this slug');
    }
    return outcome;
  }

  async rename(categoryId: string, rawName: string, signal: AbortSignal): Promise<Category> {
    const name = cleanName(rawName);
    refuse({ name: categoryNameProblem(name) });
    const outcome = isUuid(categoryId)
      ? await this.categories.rename(categoryId, name, signal)
      : undefined;
    if (!outcome) throw notFound();
    if (outcome === 'name_taken') throw nameTaken();
    return outcome;
  }

  async delete(categoryId: string, signal: AbortSignal): Promise<void> {
    const outcome = isUuid(categoryId)
      ? await this.categories.delete(categoryId, signal)
      : 'category_not_found';
    if (outcome === 'category_not_found') throw notFound();
    if (outcome === 'category_in_use') {
      const message = 'Products use this category; they must move to another one first';
      throw new AppError('conflict', 'category_in_use', message);
    }
  }
}

const notFound = () => new AppError('not_found', 'category_not_found', 'Category not found');
const nameTaken = () => new AppError('conflict', 'name_taken', 'Another category has this name');

function refuse(problems: Record<string, string | undefined>): void {
  const fields = Object.fromEntries(
    Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  if (Object.keys(fields).length > 0) {
    throw new AppError('validation', 'validation_failed', 'Invalid category fields', { fields });
  }
}
