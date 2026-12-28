# ADR 017: Money in TypeScript, and products without variants

Status: Accepted

## Context

[ADR 001](001-money-as-int64.md) stores money as whole VND in `BIGINT`. [ADR 006](006-nestjs-and-drizzle.md) left the TypeScript type open: a `number` is exact only up to 2^53 - 1, about 9 quadrillion. Products are the first thing with a price.

Shops also sell one thing in several sizes or colors. Whether the model knows about that affects the cart, stock, and orders.

## Decision

**A checked `number`.** `Vnd` is a number that passed `vnd()`, which refuses fractions, negative amounts, and anything outside the exact range. TypeScript rejects a plain number where a `Vnd` is expected. The result of a calculation is a plain number again, so it must pass `vnd()` too. A sum or product of exact amounts that would be rounded always lands outside the exact range, so the check catches it.

`bigint` has no such limit. But `JSON.stringify` refuses it, and clients would have to read prices from text. The largest price here is one billion VND, so an order would need nine million of them to reach the limit.

**Checked at each border.** The JSON reader accepts only plain integers, so `1e3` and `1000.0` cannot slip in. The database column type checks what it reads, because the driver returns `BIGINT` as text. A `CHECK` constraint repeats the price range.

**No variants in v1.** A product has one price and, later, one stock count. A shirt in three sizes is three products. Variants would make every cart line, reservation, and order line point to a variant, and none of that exists yet.

**Products are never deleted.** Orders will refer to them. A seller takes a product back to draft instead.

**Publishing asks vendor.** `SellerShops` returns the user's shop and whether it is approved. Catalog stores only the shop's ID, without a foreign key ([ADR 014](014-module-boundaries.md)).

## Consequences

Totals over many orders can exceed the exact range one day. PostgreSQL adds `BIGINT` values exactly as `NUMERIC`, and `vnd()` fails rather than returning a rounded total.

Adding variants later needs a migration that gives every product one variant, and changes in cart and order.

A shop that is suspended while a product is being published can end up with a published product. The public catalog must check the shop itself.

Orders must store the price they were made with, because a seller can change it at any time.
