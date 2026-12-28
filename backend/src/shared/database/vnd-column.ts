import { customType } from 'drizzle-orm/pg-core';
import { type Vnd, vnd } from '../money/vnd.js';

/** A BIGINT amount. The driver returns it as text, which is checked before use. */
export const vndColumn = customType<{ data: Vnd; driverData: string }>({
  dataType: () => 'bigint',
  toDriver: (amount) => String(vnd(amount)),
  fromDriver: (text) => vnd(Number(text)),
});
