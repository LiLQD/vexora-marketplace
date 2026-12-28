import { AppError } from '../../../shared/errors/app-error.js';
import { vnd } from '../../../shared/money/vnd.js';
import { type Page, readCursor, toPage } from '../../../shared/paging/page.js';
import { tidyText } from '../../../shared/text/plain-text.js';
import { isUuid } from '../../../shared/text/uuid.js';
import {
  descriptionProblem,
  nameProblem,
  priceProblem,
  quantityProblem,
  PRODUCT_STATUSES,
  type Product,
  type ProductChanges,
  type ProductDetails,
  type ProductRepository,
  type ProductSummary,
  type Sellers,
} from '../domain/product.js';

const PAGE_SIZE = 20;

type Input = { name?: string; description?: string; price?: number; categoryId?: string };

/** What sellers do with the products of their own shop. */
export class ManageProducts {
  constructor(
    private readonly products: ProductRepository,
    private readonly sellers: Sellers,
  ) {}

  /** Creates a draft. */
  async create(userId: string, input: Input, signal: AbortSignal): Promise<Product> {
    const { name = '', description = '', price } = input;
    const details = checked({ ...input, name, description, price });
    const shopId = await this.approvedShop(userId, signal);
    const outcome = await this.products.create(shopId, details, signal);
    if (outcome === 'category_not_found') throw unknownCategory();
    return outcome;
  }

  /** Someone without a shop has no products. */
  async list(
    userId: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<Page<ProductSummary>> {
    const after = cursor === undefined ? undefined : readCursor(cursor);
    if (cursor !== undefined && !after) {
      const fields = { cursor: 'is not one that this list returned' };
      throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
    }
    const seller = await this.sellers.find(userId, signal);
    if (!seller) return { items: [], nextCursor: null };
    const found = await this.products.list(seller.shopId, after, PAGE_SIZE + 1, signal);
    return toPage(found, PAGE_SIZE, ({ createdAt, id }) => ({ at: createdAt, id }));
  }

  async find(userId: string, productId: string, signal: AbortSignal): Promise<Product> {
    return this.own(userId, productId, signal, (shopId, id) =>
      this.products.find(shopId, id, signal),
    );
  }

  /** Works for a suspended shop too, so that its owner can correct products. */
  async update(
    userId: string,
    productId: string,
    input: Input,
    signal: AbortSignal,
  ): Promise<Product> {
    if (Object.keys(input).length === 0) {
      const message = 'Give a name, description, price, or category to change';
      throw new AppError('validation', 'validation_failed', message);
    }
    const changes = checked(input);
    return this.own(userId, productId, signal, (shopId, id) =>
      this.change(shopId, id, changes, signal),
    );
  }

  /** Only publishing needs an approved shop and a category. */
  async setStatus(
    userId: string,
    productId: string,
    rawStatus: string,
    signal: AbortSignal,
  ): Promise<Product> {
    const status = PRODUCT_STATUSES.find((known) => known === rawStatus);
    if (!status) {
      const fields = { status: `must be one of: ${PRODUCT_STATUSES.join(', ')}` };
      throw new AppError('validation', 'validation_failed', 'Invalid status fields', { fields });
    }
    if (status === 'published') await this.approvedShop(userId, signal);
    return this.own(userId, productId, signal, (shopId, id) =>
      this.change(shopId, id, { status }, signal),
    );
  }

  /** Works for a suspended shop too, like other edits. */
  async setQuantity(
    userId: string,
    productId: string,
    input: { quantity?: number; expected?: number },
    signal: AbortSignal,
  ): Promise<Product> {
    const { quantity, expected } = input;
    const problems = [quantityProblem(quantity), quantityProblem(expected)];
    if (quantity === undefined || expected === undefined || problems.some(Boolean)) {
      const fields = {
        ...(problems[0] && { quantity: problems[0] }),
        ...(problems[1] && { expected_quantity: problems[1] }),
      };
      throw new AppError('validation', 'validation_failed', 'Invalid stock fields', { fields });
    }
    return this.own(userId, productId, signal, async (shopId, id) => {
      const change = { quantity, expected };
      const outcome = await this.products.setQuantity(shopId, id, change, signal);
      if (outcome === 'stock_changed') {
        const message = 'The quantity changed after you read it; read it again';
        throw new AppError('conflict', 'stock_changed', message);
      }
      if (outcome === 'stock_reserved') {
        const message = 'The quantity cannot be lower than what is reserved for orders';
        throw new AppError('conflict', 'stock_reserved', message);
      }
      return outcome;
    });
  }

  private async change(
    shopId: string,
    productId: string,
    changes: Parameters<ProductRepository['update']>[2],
    signal: AbortSignal,
  ): Promise<Product | undefined> {
    const outcome = await this.products.update(shopId, productId, changes, signal);
    if (outcome === 'category_not_found') throw unknownCategory();
    if (outcome === 'category_required') {
      const message = 'Choose a category before you publish the product';
      throw new AppError('conflict', 'category_required', message);
    }
    return outcome;
  }

  private async approvedShop(userId: string, signal: AbortSignal): Promise<string> {
    const seller = await this.sellers.find(userId, signal);
    if (!seller?.approved) {
      const message = 'You need an approved shop to sell products';
      throw new AppError('conflict', 'shop_not_approved', message);
    }
    return seller.shopId;
  }

  /** A product of another shop looks like one that does not exist. */
  private async own(
    userId: string,
    productId: string,
    signal: AbortSignal,
    work: (shopId: string, productId: string) => Promise<Product | undefined>,
  ): Promise<Product> {
    const seller = isUuid(productId) ? await this.sellers.find(userId, signal) : undefined;
    const product = seller && (await work(seller.shopId, productId.toLowerCase()));
    if (!product) throw new AppError('not_found', 'product_not_found', 'Product not found');
    return product;
  }
}

const invalid = (fields: Record<string, string>) =>
  new AppError('validation', 'validation_failed', 'Invalid product fields', { fields });
const unknownCategory = () => invalid({ category_id: 'is not a category' });

/** Checks the fields that are present, even when undefined, and returns only those. */
function checked(
  input: Input & { name: string; description: string },
): ProductDetails & { categoryId?: string };
function checked(input: Input): ProductChanges;
function checked(input: Input): ProductChanges {
  const { categoryId } = input;
  const name = input.name === undefined ? undefined : tidyText(input.name);
  const description = input.description === undefined ? undefined : tidyText(input.description);
  const problems = {
    name: name === undefined ? undefined : nameProblem(name),
    description: description === undefined ? undefined : descriptionProblem(description),
    price: 'price' in input ? priceProblem(input.price) : undefined,
    category_id: categoryId === undefined || isUuid(categoryId) ? undefined : 'is not a category',
  };
  const fields = Object.fromEntries(
    Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  if (Object.keys(fields).length > 0) throw invalid(fields);
  return {
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description }),
    ...(input.price !== undefined && { price: vnd(input.price) }),
    ...(categoryId !== undefined && { categoryId }),
  };
}
