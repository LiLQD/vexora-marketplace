# ADR 016: Public shop and suspension

Status: Accepted

## Context

Strangers can now read what a user wrote. A shop must disappear when an admin closes it or when its owner's account is closed, and the account belongs to another module.

## Decision

**Ask IAM on every view.** The page reads the shop, then asks `UserContacts` whether the owner is active. The alternative is to copy the owner's status into vendor. That saves a query, but the copy must follow every change through events between the modules, and is wrong while one is late or lost. With one process and two lookups by unique key, being right is the cheaper choice. A cache or events can come when measurements ask for them.

**If the owner cannot be checked, show nothing.** The page then returns 503. Showing a closed shop is worse than a short outage.

**One 404.** Waiting, rejected, suspended, hidden, and unknown shops look the same. Otherwise anyone could learn that a shop was suspended or its owner banned. The response time can still differ slightly, because fewer queries run for an unknown slug. That is accepted: the slugs are not secret.

**The name and slug are fixed after approval.** They are what the review was about. Otherwise a shop could be approved under a harmless name and then call itself "Vexora Official". Renaming would need a second review while the old name stays public, which v1 leaves out.

**The description stays editable, without a new review.** Shops need to keep it current. An admin can suspend a shop that misuses it.

**Suspending names no version, restoring does.** A suspension has to work even while the owner keeps editing. Restoring makes a text public again, so the admin must have read exactly that text, as in [ADR 015](015-shop-review.md).

**Its own history table.** `shop_reviews` allows one decision per version. A shop can be suspended and restored several times without an edit, so those changes have their own table.

## Consequences

Vendor cannot show a page while IAM is unavailable. If the modules become separate services, this call needs a time limit and probably a short cache.

A bad description is public until an admin acts.

An approval that crosses with the suspension of its owner's account ([ADR 015](015-shop-review.md)) is harmless now: the shop is approved, but not shown.

`catalog` and `order` need the same rule before a shop may sell. Vendor should then export it, so it exists once.
