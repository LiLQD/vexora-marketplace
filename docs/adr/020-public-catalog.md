# ADR 020: Public catalog across modules

Status: Accepted

## Context

A product may be shown only while its shop is approved and the shop's owner has an active account. Catalog, vendor, and IAM each own one of these facts, and there are no joins between modules ([ADR 014](014-module-boundaries.md)). For one shop page, [ADR 016](016-public-shop.md) asks the other module every time. A list has up to twenty products from as many shops.

## Decision

**Read, ask, leave out.** Catalog reads a page of published products, asks vendor about all their shops in one call, and leaves out those of closed shops. Vendor asks IAM about all owners in one call. That is three queries for a page, whatever its length.

The alternative is to copy the state of shops into catalog through events. Then one query is enough, but the copy is wrong while an event is late or lost, and a suspended shop could keep selling. That can be worth it when measurements show that these queries matter.

**Pages can be short.** Leaving products out after reading makes holes. Catalog reads on to fill the page, but at most five times, so a closed shop with thousands of products cannot make one request arbitrarily slow. The cursor marks the last product that was looked at, not the last one shown, so nothing is skipped or repeated. Clients must follow `next_cursor` and not count products.

**The rule exists once.** Vendor's `OpenShops` decides which shops are open, for the shop page and for catalog. `order` will use it too.

**Ordered by first publication.** A creation date would bury a draft that was finished weeks later. The last publication would let sellers return to the top by publishing again.

**Partial indexes.** There is one index for each way to browse (all, by category, by shop), only over published products and in the order of the list. PostgreSQL then reads about one page instead of sorting all matches. A test checks this with 20,000 products.

**Only "in stock" is public.** The exact number tells competitors how much a shop sells.

## Consequences

The product and its shop are read one after the other. A shop that closes in between can appear in that one answer.

The two calls go through the modules' own services. If the modules are separated, each page costs two network calls, and a cache or a copy becomes more attractive.

A total number of products cannot be shown, because catalog alone does not know it.
