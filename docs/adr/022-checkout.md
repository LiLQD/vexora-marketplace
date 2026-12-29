# ADR 022: Checkout across modules

Status: Accepted

## Context

Placing an order touches three modules: the order is saved, catalog holds the stock, and the cart loses the items. Each has its own schema, and may later be its own service ([ADR 014](014-module-boundaries.md)), so no transaction covers all three. A request can stop between any two steps. The buyer then sees an error, does not know whether they ordered, and presses the button again.

## Decision

**Steps that can be repeated.** Checkout runs in this order:

1. Save the order with its items, in the state `placing`. Nobody can see it yet.
2. Reserve the stock under the order's ID ([ADR 018](018-stock-reservations.md)).
3. Move the order to `pending_payment`. From here on it counts.
4. Remove the ordered items from the cart.

After a failure anywhere, the same request finds the saved order and runs the remaining steps. Steps that already happened change nothing.

**`Idempotency-Key` is required.** The client chooses a random key for each checkout. The key is unique per buyer in the database, so simultaneous requests also end in one order. The same key with other details is refused, because returning the earlier order would hide that the new address was ignored.

**A refused order is removed carefully.** If the stock is short, the order moves to `abandoned`, its reservation is released, and only then is it deleted. Two copies of a request can disagree: one finds too little stock, and the other gets items that were returned a moment later. The order's state is changed under a row lock and decides which one counts. Releasing closes the ID, so a late reservation cannot hold stock for an order that no longer exists. Deleting the order directly would have allowed that.

**The buyer confirms the total.** The request carries the total that the buyer saw. If a price changed since then, nothing is ordered.

**One shop per order.** Shops pack, ship, and cancel on their own, so each needs its own order. A buyer with items from three shops checks out three times. One payment for several orders can be added as a group above them.

**Orders keep copies.** Names, prices, the shop's name, and the recipient are stored with the order. A seller can change a product at any time, but not what was agreed.

**The cart keeps newer changes.** Only items with the ordered quantity, unchanged since the order was saved, are removed. So a request that is repeated days later does not remove a product that the buyer added again.

Alternatives considered:

- One transaction over all schemas is simpler and works today, but it would tie the modules together for good.
- Events with an outbox would let the steps run later. The buyer waits for the answer anyway, so direct calls are enough. Events come when something must react to an order without the buyer waiting.
- Removing the items from the cart before the order counts would lose the cart if the order were then refused.

## Consequences

Until orders expire (feature 2 of the [roadmap](../order-roadmap.md)), an unpaid order holds its stock forever. So does an order that failed after step 2 and was never retried.

An unfinished order keeps the price that the buyer confirmed, even if the retry comes much later.

If only the last step fails, the buyer gets an error although the order exists. It is in their list, and repeating the request returns it.

Two different keys for the same cart can make two orders. The client has to keep the key until it has an answer.

The comparison in the last step uses times from two modules. They share one database clock now. Separate databases would need a version number in the cart instead.
