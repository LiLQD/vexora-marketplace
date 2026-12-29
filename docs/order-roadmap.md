# Order roadmap

Status: Approved on 2026-12-29. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Checkout](checkout.md) | A buyer orders the items of one shop from the cart, and views their orders | Implemented |
| 2. [Cancelling and expiry](order-cancellation.md) | A buyer cancels an unpaid order. Unpaid and unfinished orders expire and give their stock back | Implemented |
| 3. Fulfilment | Sellers pack and ship paid orders, and buyers confirm the arrival | Planned |

Not included in v1: vouchers, shipping fees, saved addresses, partial cancellations, and returns.

`payment` comes after this module. It confirms paid orders and handles refunds.

## Order states

```text
pending_payment -> confirmed -> packing -> shipping -> delivered -> completed
       |               |           |
       v               +-----+-----+
   cancelled                 v
                          refunded
```

Every other change is refused. Before payment an order is cancelled; afterwards it is refunded, until it ships. The internal states `placing` and `abandoned` come before `pending_payment` and are never shown ([ADR 022](adr/022-checkout.md)).

## Left open

- `payment` must check `expires_at`, and return money that arrives for a cancelled order ([ADR 023](adr/023-order-expiry.md)).
- Feature 3 needs an index by shop, and must call `ship` in catalog's `StockReservations`.
