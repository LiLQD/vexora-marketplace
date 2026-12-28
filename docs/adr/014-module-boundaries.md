# ADR 014: Module boundaries

Status: Accepted

## Context

`vendor` is the second module. It needs to know who is logged in, which IAM decides. The modules share one process and one database, so nothing stops one from reading the other's tables or classes. Once that happens, they can no longer be split or changed on their own.

## Decision

**One entry point.** Each module has an `index.ts` with everything others may use. IAM exports its Nest module, the two guards, `@CurrentUser()`, the `User` type, and `UserContacts`, which returns a user's email and whether they are active. Lint rejects any other import between modules, so CI fails instead of relying on review. The first-admin command is the one exception: it is part of IAM, but starts outside its folder.

**One schema and one migration history per module.** `vendor.shops` lives beside its own `drizzle_migrations` table. Modules can add migrations without agreeing on an order.

**No foreign key to another module.** A shop stores its owner's user ID as a plain value. The ID comes from the session, never from the request, so it was a real user when the shop was created. IAM never deletes accounts, so it stays one.

**Shared code has no business rules.** Checks for plain text moved to `shared/`, because both modules need them. Errors, HTTP, and database helpers were already there.

## Consequences

The database cannot catch a wrong owner ID. If accounts are ever erased, IAM has to tell the other modules.

A query cannot join a shop with its owner's email. It needs a call to IAM, which is slower but keeps working if IAM becomes a separate service.

IAM exports its whole `User`, including the email and platform roles. That is simple while everything runs in one process. A separate service would send less.

Lint checks imports, not SQL text. Queries go through each module's own `schema.ts`, so a query into another schema would stand out in review.
