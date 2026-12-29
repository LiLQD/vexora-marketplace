import { lineTotal, type Order, type OrderSummary } from '../../domain/order.js';

const base = ({ id, status, total, createdAt, completesAt, refundReason }: OrderSummary) => ({
  id,
  status,
  total,
  created_at: createdAt,
  // It no longer matters once the order is completed.
  completes_at: status === 'delivered' ? completesAt : null,
  refund_reason: refundReason,
});
const details = ({ items, recipient }: Order) => ({
  items: items.map((item) => ({
    product_id: item.productId,
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    line_total: lineTotal(item),
  })),
  recipient: { name: recipient.name, phone: recipient.phone, address: recipient.address },
});

/** For the buyer. */
export const summarize = (order: OrderSummary) => ({
  ...base(order),
  shop: { name: order.shop.name, slug: order.shop.slug },
  // It no longer matters once the order is paid or cancelled.
  expires_at: order.status === 'pending_payment' ? order.expiresAt : null,
  cancel_reason: order.cancelReason,
});
export const present = (order: Order) => ({ ...summarize(order), ...details(order) });

/** For the seller. The list leaves out who gets the order. */
export const summarizeForShop = base;
export const presentForShop = (order: Order) => ({ ...base(order), ...details(order) });
