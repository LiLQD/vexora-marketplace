import { isUuid } from '../text/uuid.js';

/** Where an item stands in a list ordered by time. The ID decides between equal times. */
export type Position = { at: Date; id: string };

export type Page<T> = { items: T[]; nextCursor: string | null };

/** Ask for one more item than fits, which shows whether there is another page. */
export function toPage<T>(found: T[], size: number, positionOf: (item: T) => Position): Page<T> {
  const items = found.slice(0, size);
  const last = items.at(-1);
  return { items, nextCursor: found.length > size && last ? writeCursor(positionOf(last)) : null };
}

// A cursor holds the position itself, not only the ID: the item may move in the list meanwhile.
export const writeCursor = ({ at, id }: Position): string =>
  Buffer.from(`${at.toISOString()} ${id}`).toString('base64url');

/** Returns undefined for anything that is not a cursor from toPage(). */
export function readCursor(cursor: string): Position | undefined {
  const [time = '', id = ''] = Buffer.from(cursor, 'base64url').toString().split(' ');
  const at = new Date(time);
  if (!/^20\d\d-/.test(time) || Number.isNaN(at.getTime()) || !isUuid(id)) return undefined;
  return writeCursor({ at, id }) === cursor ? { at, id } : undefined;
}
