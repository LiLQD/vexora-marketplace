import { plainTextProblem } from '../../../shared/text/plain-text.js';

export const SHOP_STATUSES = ['pending', 'approved', 'rejected', 'suspended'] as const;
export type ShopStatus = (typeof SHOP_STATUSES)[number];

export type ShopDetails = {
  name: string;
  /** The shop's part of its public web address. */
  slug: string;
  description: string;
};

export type Shop = ShopDetails & {
  id: string;
  status: ShopStatus;
  /** Null unless the shop is rejected. */
  rejectionReason: string | null;
  /** Null unless the shop is suspended. */
  suspensionReason: string | null;
  /** Null until the shop is approved. */
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Names that could pass for the platform itself, or that its own pages may need.
const RESERVED = new Set(
  `about account admin api app assets auth blog cart catalog categories checkout contact help
  iam legal login logout me new official orders payment payments privacy products register
  search security seller sellers settings shop shops static status support system terms users
  vendor vendors vexora www`.split(/\s+/),
);

function slugProblem(slug: string): string | undefined {
  if (slug === '') return 'is required';
  if (slug.length < 3 || slug.length > 50) return 'must contain 3 to 50 characters';
  if (!SLUG.test(slug)) return 'must contain only lowercase letters, digits, and single hyphens';
  return RESERVED.has(slug) ? 'is reserved' : undefined;
}

/** Whether a shop could have this slug. */
export const isSlug = (text: string): boolean => slugProblem(text) === undefined;

/** Removes surrounding whitespace, and uses one kind of line break. */
export const tidyText = (text: string): string => text.replaceAll('\r\n', '\n').trim();

/** Tidies the texts. The slug must be exact. */
export function cleanDetails<T extends Partial<ShopDetails>>(details: T): T {
  const { name, description } = details;
  return {
    ...details,
    ...(name !== undefined && { name: tidyText(name) }),
    ...(description !== undefined && {
      description: tidyText(description),
    }),
  };
}

/** Returns why fields are refused. Fields that are not given are not checked. */
export function detailProblems({
  name,
  slug,
  description,
}: Partial<ShopDetails>): Record<string, string> {
  const problems = {
    name: name === '' ? 'is required' : plainTextProblem(name ?? '', 50),
    slug: slug === undefined ? undefined : slugProblem(slug),
    description:
      description === ''
        ? 'is required'
        : plainTextProblem(description ?? '', 500, { lineBreaks: true }),
  };
  return Object.fromEntries(
    Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/**
 * An approved shop keeps the name and slug that were reviewed. Otherwise it could
 * pass the review as one shop and then pretend to be another.
 */
export function changesFixedIdentity(
  shop: Pick<Shop, 'name' | 'slug' | 'status'>,
  { name = shop.name, slug = shop.slug }: Partial<ShopDetails>,
): boolean {
  const isFixed = shop.status === 'approved' || shop.status === 'suspended';
  return isFixed && (name !== shop.name || slug !== shop.slug);
}

/** A user owns at most one shop, and no two shops share a slug. An aborted signal must leave no later effect. */
export interface ShopRepository {
  create(
    ownerId: string,
    details: ShopDetails,
    signal: AbortSignal,
  ): Promise<Shop | 'shop_exists' | 'slug_taken'>;
  findByOwner(ownerId: string, signal: AbortSignal): Promise<Shop | undefined>;
  /**
   * Changes only the given details. A rejected shop waits for review again.
   * Refuses what changesFixedIdentity() describes.
   */
  update(
    ownerId: string,
    changes: Partial<ShopDetails>,
    signal: AbortSignal,
  ): Promise<Shop | 'shop_not_found' | 'shop_identity_fixed' | 'slug_taken'>;
}
