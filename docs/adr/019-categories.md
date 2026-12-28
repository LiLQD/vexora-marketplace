# ADR 019: Categories in one level

Status: Accepted

## Context

Buyers need a way to browse that does not depend on the names sellers invent. Large marketplaces use a tree of categories, with rules about which levels may hold products and what happens when a branch moves.

## Decision

**One level, managed by admins.** A product has at most one category. With few products a tree would mostly show empty branches. A parent column can be added later without changing the categories or products that exist.

**A foreign key guards deletion.** "Check that no product uses it, then delete" fails when a seller chooses the category between the two steps. The foreign key makes PostgreSQL decide: either the deletion waits and is refused, or the seller's change waits and is refused. It is allowed because both tables belong to catalog; between modules there are none ([ADR 014](014-module-boundaries.md)).

**The slug never changes.** It will be in public links. An admin can correct the name at any time, because products refer to the category by its ID.

**Names are compared without case.** A unique index on the lowercase name decides, so two admins cannot create the same category at once. The index and the order of the list name the Vietnamese ICU collation. Otherwise the result for letters such as Đ would depend on how the database was created. Names are stored in one Unicode form (NFC), because "ú" can be written in two ways that look the same.

**Publishing needs a category, in the code only.** A `CHECK` constraint would also apply to products that were published before categories existed, and would refuse even a corrected price. The update itself requires the category, so there is no gap between check and change. A seller cannot remove a category, so a published product cannot lose it.

## Consequences

PostgreSQL must be built with ICU. The official images are.

An operating system or ICU upgrade can change the collation, and then the index has to be rebuilt. PostgreSQL warns about this.

Retiring a category that is in use needs its sellers to move their products. Moving them for the sellers can be added when it is needed.
