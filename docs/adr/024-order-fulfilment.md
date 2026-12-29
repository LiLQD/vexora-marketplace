# ADR 024: Fulfilment

Status: Accepted

## Context

A paid order has to reach its buyer. The seller packs and ships it, and at some point it counts as finished, so that the seller can be paid. No carrier is connected that could say when a parcel arrived.

Shipping touches two modules: the order changes its state, and catalog takes the items out of the stock. The process can stop between the two. A refund can also arrive while the seller is shipping.

## Decision

**The state first, then the stock**, as for cancelling ([ADR 023](023-order-expiry.md)). The row lock on the order decides between shipping and refunding, so only one of them happens. `stock_shipped_at` is set after catalog confirms. A shipped order without it is unfinished work that the cleanup finds, also when the order was delivered or completed meanwhile. Shipping twice changes nothing ([ADR 018](018-stock-reservations.md)).

A crash in between is harmless for buyers: the items are still reserved, so nobody else can order them.

**The seller reports the delivery, and the buyer confirms it.** Confirming completes the order. It also works while the order is `shipping`, so a seller who forgets to report does not block the buyer.

**A delivered order completes by itself after seven days.** Otherwise a buyer who never answers would keep the seller from being paid. The date is stored with each order, so changing the rule later does not change orders that already exist.

**Sellers see only paid orders.** An unpaid one may never need them, and it contains a name, phone number, and address. The list leaves these out too.

**A suspended shop can finish its paid orders.** Suspension stops new sales. Blocking shipments would punish buyers who have already paid.

Alternatives considered:

- Only the buyer reports the arrival. No false deliveries, but many orders would never finish.
- Taking the items out of the stock when the order is paid. The numbers would then be wrong for refunds before shipping, and the shelf still holds the items.

## Consequences

A dishonest seller can report a delivery that never happened, and the order completes after seven days unless someone steps in. Disputes and carriers are the real answer, and neither is part of v1.

`payment` should pay sellers for completed orders only. For a refund it must change the state first and then release the stock, and repair a crash in between.
