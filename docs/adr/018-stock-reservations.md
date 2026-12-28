# ADR 018: Stock and reservations

Status: Accepted

## Context

Two buyers who both read "1 left" can both buy it, unless the check and the change are one step. An order can hold several products, and is paid some time after it is placed.

`order` will be another module and later perhaps another service ([ADR 014](014-module-boundaries.md)). It cannot share a transaction with catalog, so it can lose an answer and must be able to ask again.

## Decision

**Two counters.** `catalog.stock` holds `quantity` and `reserved`. An order raises `reserved`; shipping lowers both. A `CHECK` constraint refuses `reserved > quantity`, so a mistake in the code fails instead of overselling. The counters have their own table, so orders and edits of a product's text do not wait for each other.

**Row locks in one order.** A reservation locks the stock rows of all its products, sorted by ID, then checks and changes them. Without the fixed order, two orders for A and B could each hold one row and wait for the other.

**Named by the order.** `catalog.reservations` has one row per order. The first call inserts it, and a repeated or simultaneous call finds it and changes nothing. The same order with other items is refused.

**Release closes the order.** It leaves a row even if nothing was reserved. Otherwise a slow reservation could arrive after the cancellation and hold items forever.

**Sellers send the quantity they saw.** A request such as "add 20" would add 40 when it is repeated after a network error. With an expected quantity, the repeated request finds the quantity already set, and a second tab cannot overwrite a newer value unnoticed.

Alternatives considered:

- One `UPDATE ... WHERE quantity - reserved >= n` per product needs no separate lock, but several products still need a fixed order, and it does not say how many are left.
- Distributed locks or counters in Redis add a second place that can disagree with PostgreSQL. They belong to v2, if measurements show a need.

## Consequences

Orders for one popular product run one after another. This has not been measured.

`order` must release what it does not ship. Catalog cannot know how long a buyer may take to pay.

If the quantity changed and came back to the expected value in between, the change is accepted. The seller still gets the number they asked for.
