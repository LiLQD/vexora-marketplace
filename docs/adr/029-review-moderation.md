# ADR 029: Replies and moderation

Status: Accepted

## Context

A review is public as soon as it is written. Sellers need a way to answer, and admins a way to take down abuse. The buyer controls the text, and can edit or remove it at any moment, also while an admin decides.

## Decision

**A hidden review is locked.** Its buyer can neither edit nor remove it. If removing were allowed, the unique constraint would be free again, and the same text could be posted at once. The buyer has to ask an admin, which v1 accepts.

**Neither change names a version.** Restoring a shop does ([ADR 016](016-public-shop.md)), because its owner can edit it while it is suspended. A locked review is still the one the admin read. Hiding has to work while the buyer keeps editing. All changes lock the same row, so the history gets the text that was really hidden.

**The history has no foreign key to the review.** A restored review can be removed again. Its history keeps the rating, text, and reply that were judged, so a decision can still be explained.

**Hidden ratings do not count.** A review that breaks the rules should not move the average either. This gives admins influence on the average, which is why each decision needs a reason and is kept, and why nobody decides about their own review or shop.

**The reply is part of the review.** It is stored in the same row, because there is at most one and it never exists alone. The seller can replace it, so a typo does not stay forever.

**`ProductShops` answers for every product.** `ProductOffers` knows only public ones. With it, admins could unpublish their own product and then hide its bad reviews.

## Consequences

`engagement` now needs `vendor` as well. Answering or moderating returns 503 when vendor or catalog is unavailable.

A buyer can change a review after the seller answered, so that the answer no longer fits. Both dates are public, and the seller can edit the answer.
