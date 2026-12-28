import type {
  ReservationItem,
  ReservationRepository,
  ReserveOutcome,
} from '../domain/reservation.js';

/** For the order module. It checks what callers must get right, so mistakes are not user errors. */
export class StockReservations {
  constructor(private readonly reservations: ReservationRepository) {}

  async reserve(
    orderId: string,
    items: readonly ReservationItem[],
    signal: AbortSignal,
  ): Promise<ReserveOutcome> {
    const isCount = ({ quantity }: ReservationItem) =>
      Number.isSafeInteger(quantity) && quantity > 0;
    if (items.length === 0 || !items.every(isCount)) {
      throw new RangeError('a reservation needs items with whole quantities above zero');
    }
    if (new Set(items.map(({ productId }) => productId)).size !== items.length) {
      throw new RangeError('a reservation names each product once');
    }
    return this.reservations.reserve(orderId, items, signal);
  }

  async release(orderId: string, signal: AbortSignal): Promise<'released' | 'already_shipped'> {
    return this.reservations.release(orderId, signal);
  }

  async ship(orderId: string, signal: AbortSignal): Promise<'shipped' | 'not_reserved'> {
    return this.reservations.ship(orderId, signal);
  }
}
