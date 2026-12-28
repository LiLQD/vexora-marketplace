const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Returns why text cannot be a part of a web address. */
export function slugProblem(slug: string): string | undefined {
  if (slug === '') return 'is required';
  if (slug.length < 3 || slug.length > 50) return 'must contain 3 to 50 characters';
  if (!SLUG.test(slug)) return 'must contain only lowercase letters, digits, and single hyphens';
  return undefined;
}
