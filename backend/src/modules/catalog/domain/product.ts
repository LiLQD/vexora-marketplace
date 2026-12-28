import type { Vnd } from '../../../shared/money/vnd.js';
import type { Position } from '../../../shared/paging/page.js';
import { plainTextProblem } from '../../../shared/text/plain-text.js';

/** Only published products can become public. */
export const PRODUCT_STATUSES = ['draft', 'published'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export type ProductDetails = { name: string; description: string; price: Vnd };

export type Product = ProductDetails & {
  id: string;
  status: ProductStatus;
  createdAt: Date;
  updatedAt: Date;
};
export type ProductSummary = Omit<Product, 'description'>;

const [MIN_PRICE, MAX_PRICE] = [1_000, 1_000_000_000];

export function nameProblem(name: string): string | undefined {
  return name === '' ? 'is required' : plainTextProblem(name, 120);
}

export function descriptionProblem(description: string): string | undefined {
  if (description === '') return 'is required';
  return plainTextProblem(description, 5_000, { lineBreaks: true });
}

export function priceProblem(price: number | undefined): string | undefined {
  if (price === undefined) return 'is required';
  if (Number.isSafeInteger(price) && price >= MIN_PRICE && price <= MAX_PRICE) return undefined;
  return `must be a whole number of VND from ${MIN_PRICE} to ${MAX_PRICE}`;
}

/** Finds products only within the given shop. An aborted signal must leave no later effect. */
export interface ProductRepository {
  create(shopId: string, details: ProductDetails, signal: AbortSignal): Promise<Product>;
  /** The newest first, starting behind a position. */
  list(
    shopId: string,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<ProductSummary[]>;
  find(shopId: string, productId: string, signal: AbortSignal): Promise<Product | undefined>;
  /** Changes only what is given. */
  update(
    shopId: string,
    productId: string,
    changes: Partial<ProductDetails & { status: ProductStatus }>,
    signal: AbortSignal,
  ): Promise<Product | undefined>;
}

/** Implemented by vendor, which owns the shops. */
export interface Sellers {
  find(
    userId: string,
    signal: AbortSignal,
  ): Promise<{ shopId: string; approved: boolean } | undefined>;
}
