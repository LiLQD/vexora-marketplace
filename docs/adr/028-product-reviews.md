# ADR 028: Product reviews

Status: Accepted

## Context

A review is only worth something if its author had the product. Orders know who received what, catalog knows which products are public, and IAM knows names. Reviews belong to none of them, and there are no joins between modules ([ADR 014](014-module-boundaries.md)).

## Decision

**Ask `order` first, then save.** `CompletedPurchases` answers whether a completed order of the buyer contains the product. The two steps are not in one transaction, but need none: `completed` is a final state, so a yes can never become wrong before the review is saved.

**One review for each buyer and product.** A unique constraint decides, also when requests arrive together. Buying something ten times must not count ten times in the average. A review for each order, as on Shopee, shows how quality changes, but needs a rule against that.

**Set, not add.** `PUT` holds the whole review, as in the cart ([ADR 021](021-cart.md)), so repeating it after a lost answer is harmless. Editing keeps the original date. Otherwise anyone could return to the top of the list with a small change.

**The average is computed when it is read.** It is always right, and there is no counter that could drift. The index on the product contains the rating, so PostgreSQL does not need the table for it. A stored sum can follow when measurements show that it matters.

**Display names become public, emails never do.** `PublicNames` returns only names, and only of active accounts, in one call per page. IAM decides who has a public name, so a deactivated user disappears at once.

**`engagement` depends on `catalog`, not the other way around.** Catalog therefore cannot show ratings without a cycle. If product lists need them, an event can copy the average into catalog.

## Consequences

A page needs catalog, vendor, IAM, and engagement. If one is unavailable, the answer is 503.

Users chose their display name when only they could see it. Nothing is deployed, so nobody is surprised, but a frontend has to say that the name is public.

A wrong delivery report also completes an order ([ADR 024](024-order-fulfilment.md)). Its buyer can then review something that never arrived, which is what other buyers want to know.
