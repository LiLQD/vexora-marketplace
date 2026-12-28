# ADR 021: Cart without reservations

Status: Accepted

## Context

A cart can stay untouched for weeks. Meanwhile prices change, stock runs out, and shops close. The cart belongs to its own module, while all of these facts belong to catalog and vendor.

## Decision

**The cart reserves nothing.** Otherwise one person could empty a shop by filling a cart and leaving, and every reservation would need a time limit. Stock is held when an order is placed ([ADR 018](018-stock-reservations.md)). So the last item can be in many carts, and the first order gets it.

**Prices are never stored.** The cart holds product IDs and quantities, and asks catalog's `ProductOffers` for the rest on every view, in one call for all products. A stored price would have to be corrected later or would promise something the shop no longer offers. The name is stored, but only shown when the product is no longer public, so that the buyer knows what is missing.

**Set, not add.** "Add one" counts twice when a request is repeated after a lost answer. "Set to three" does not. The price is that the last of two tabs wins.

**Stale items stay and are marked.** Removing them silently would leave the buyer wondering. They do not count in the total.

**A row to lock.** `cart.carts` has one row per user. Setting an item locks it, so many simultaneous requests cannot pass the limit of 100 products together. `order` can use the same lock.

**PostgreSQL, for logged-in users only.** Carts survive restarts and work on every device, and no second store is needed. A cart without login would need anonymous sessions and rules for merging at login.

## Consequences

Viewing a cart needs catalog, vendor, and IAM. If one is unavailable, the answer is 503.

The limits (99 of each of 100 products, at most one billion VND each) keep every total below 10 trillion VND, far inside the exact range of numbers ([ADR 017](017-money-and-products.md)).
