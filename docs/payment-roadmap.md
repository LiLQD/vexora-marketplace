# Payment roadmap

Status: Approved on 2026-12-29. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Paying](paying.md) | A buyer pays for an order, and it reaches the seller | Implemented |
| 2. Refunds | Money that could not pay for an order goes back, and paid orders can be refunded until they ship | Planned |
| 3. Seller wallet | Completed orders add to the seller's balance, which they can withdraw | Planned |

Not included in v1: a real provider, saved cards, cash on delivery, and one payment for several orders.

## Left open

- Feature 2: who can ask for a refund. It must return every payment in `refund_due`, using `received_amount`. For an order it must change the state before it releases the stock, and repair a crash between the two ([ADR 024](adr/024-order-fulfilment.md)).
- Feature 3: whether Vexora keeps a commission. Sellers should be paid for completed orders only.
