# ADR 027: Seller wallet

Status: Accepted

## Context

Buyers pay Vexora, which owes the money to the seller once the order is completed. Orders and payments are in different modules. A seller must be paid exactly once for each order, must not withdraw more than they have, and must be able to see how a balance came about.

## Decision

**A ledger explains every balance.** Each change adds a row that is never changed or deleted, and updates the balance in the same transaction. The balance could be computed from the rows, but then every withdrawal would have to add up the whole history. One function writes both.

**Each change locks the wallet's row first.** Withdrawals of one shop therefore happen one after another, and each sees the balance that the previous one left. A constraint in the database refuses a balance below zero in any case.

**The cleanup pays sellers, not the request that completes an order.** It looks for completed orders without the mark `seller_credited_at`, adds the money, and then sets the mark. If the process stops in between, the order comes up again, and the ledger already has its row. A unique constraint allows one sale for each order. This also pays for orders that completed earlier. The money arrives up to 30 seconds later.

**The amount comes from the payment, not from the order.** Only money that was really received reaches a seller. A completed order can no longer be refunded, so nothing has to be taken back.

**Vexora keeps 5%, rounded down, as its own entry.** The seller sees the full price and the commission. The amount is saved, so a later change of the rate does not affect earlier orders.

**A withdrawal takes the money first, and the cleanup sends it.** This is the same path as for refunds ([ADR 026](026-refunds.md)): the withdrawal's ID is the key that makes a repeated request to the bank harmless. If the bank rejects it, a new entry returns the money.

Alternatives considered:

- An event when an order completes would be faster, but the events are kept in memory and are lost in a crash. The search would still be needed.
- Double-entry bookkeeping also shows Vexora's own accounts. It is worth it once there is accounting to do.
- A held balance next to the available one shows money on its way. The `pending` withdrawal already does.

## Consequences

The commission is a constant in the code. Rates for each category or shop need a table and a date from which they apply.

The bank account is saved with each withdrawal, so it stays clear where money went. It is personal data without a deletion rule yet.

A real bank answers later. Its adapter needs a state for that, and a message like the one for payments ([ADR 025](025-payments.md)).
