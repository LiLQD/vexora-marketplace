declare const checked: unique symbol;

/** An exact amount in whole VND. */
export type Vnd = number & { readonly [checked]: true };

/**
 * Checks an amount. Wrap the result of every calculation too: a sum or product of
 * exact amounts that leaves the exact range of numbers fails here.
 */
export function vnd(amount: number): Vnd {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new RangeError('not an exact VND amount');
  return amount as Vnd;
}
