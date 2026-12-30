import { AppError } from '../../../shared/errors/app-error.js';
import { type Position, readCursor } from '../../../shared/paging/page.js';

export function readPosition(cursor: string | undefined): Position | undefined {
  if (cursor === undefined) return undefined;
  const position = readCursor(cursor);
  if (position) return position;
  const fields = { cursor: 'is not one that this list returned' };
  throw new AppError('validation', 'validation_failed', 'Invalid list options', { fields });
}
