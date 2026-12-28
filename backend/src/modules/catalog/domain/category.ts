import { plainTextProblem, tidyText } from '../../../shared/text/plain-text.js';

export type CategoryDetails = {
  name: string;
  /** The category's part of public web addresses. It never changes. */
  slug: string;
};
export type Category = CategoryDetails & { id: string };

/** Uses one form for letters that Unicode can write in two ways, so equal names compare equal. */
export const cleanName = (name: string): string => tidyText(name).normalize('NFC');

export const categoryNameProblem = (name: string): string | undefined =>
  name === '' ? 'is required' : plainTextProblem(name, 60);

/**
 * No two categories share a slug, or a name in any upper or lower case. An
 * aborted signal must leave no later effect.
 */
export interface CategoryRepository {
  /** All of them, in the order of the Vietnamese alphabet. */
  list(signal: AbortSignal): Promise<Category[]>;
  create(
    details: CategoryDetails,
    signal: AbortSignal,
  ): Promise<Category | 'name_taken' | 'slug_taken'>;
  rename(
    categoryId: string,
    name: string,
    signal: AbortSignal,
  ): Promise<Category | 'name_taken' | undefined>;
  /** Refuses while any product uses the category, also one that chooses it at the same moment. */
  delete(
    categoryId: string,
    signal: AbortSignal,
  ): Promise<'deleted' | 'category_in_use' | 'category_not_found'>;
}
