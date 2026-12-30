import type { Vnd } from '../../../shared/money/vnd.js';
import type { Position } from '../../../shared/paging/page.js';
import { plainTextProblem } from '../../../shared/text/plain-text.js';
import type { Category } from './category.js';

/** Only published products can become public. */
export const PRODUCT_STATUSES = ['draft', 'published'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export type ProductDetails = { name: string; description: string; price: Vnd };

export type Stock = {
  /** What the seller has, including what is reserved. */
  quantity: number;
  /** What waits in open orders. */
  reserved: number;
};

/** What a seller can change. A chosen category can be replaced, but not removed. */
export type ProductChanges = Partial<ProductDetails & { categoryId: string }>;

export type Product = ProductDetails & {
  id: string;
  /** Null for drafts, and for products published before categories existed. */
  category: Category | null;
  status: ProductStatus;
  stock: Stock;
  createdAt: Date;
  updatedAt: Date;
};
export type ProductSummary = Omit<Product, 'description'>;

const [MIN_PRICE, MAX_PRICE] = [1_000, 1_000_000_000];
const MAX_QUANTITY = 1_000_000;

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

export function quantityProblem(quantity: number | undefined): string | undefined {
  if (quantity === undefined) return 'is required';
  if (Number.isSafeInteger(quantity) && quantity >= 0 && quantity <= MAX_QUANTITY) return undefined;
  return `must be a whole number from 0 to ${MAX_QUANTITY}`;
}

/** Finds products only within the given shop. An aborted signal must leave no later effect. */
export interface ProductRepository {
  create(
    shopId: string,
    details: ProductDetails & { categoryId?: string },
    signal: AbortSignal,
  ): Promise<Product | 'category_not_found'>;
  /** The newest first, starting behind a position. */
  list(
    shopId: string,
    after: Position | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<ProductSummary[]>;
  find(shopId: string, productId: string, signal: AbortSignal): Promise<Product | undefined>;
  /** Changes only what is given. Publishing needs a category. */
  update(
    shopId: string,
    productId: string,
    changes: ProductChanges & { status?: ProductStatus },
    signal: AbortSignal,
  ): Promise<Product | 'category_not_found' | 'category_required' | undefined>;
  /**
   * Sets the quantity if it is still the expected one, or already the new one: then
   * an earlier attempt succeeded. It cannot go below what is reserved.
   */
  setQuantity(
    shopId: string,
    productId: string,
    change: { quantity: number; expected: number },
    signal: AbortSignal,
  ): Promise<Product | 'stock_changed' | 'stock_reserved' | undefined>;
}

/** Implemented by vendor, which owns the shops. */
export interface Sellers {
  find(
    userId: string,
    signal: AbortSignal,
  ): Promise<{ shopId: string; approved: boolean } | undefined>;
}

export interface ProductShopRepository {
  /** Finds products in every status. */
  findShopId(productId: string, signal: AbortSignal): Promise<string | undefined>;
}
