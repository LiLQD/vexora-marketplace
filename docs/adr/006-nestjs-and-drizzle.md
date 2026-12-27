# ADR 006: Move the backend from Go to NestJS and Drizzle

Status: Accepted, completed on 2026-12-27

## Context

The Go backend has two complete IAM features, registration and email verification, and works well. The owner is more familiar with NestJS and wants the project to match the jobs they are targeting. There is no technical defect in Go that motivates this change. Six IAM features and every marketplace module are still unbuilt, so the cost of switching is lowest now.

Email verification depends on row locks, conditional upserts, and the database clock. The data access layer must express these without giving up type safety or hiding transaction boundaries.

## Decision

Rewrite the backend in NestJS 12 with strict TypeScript on Node.js 26 LTS. Keep the modular monolith, hexagonal module boundaries, PostgreSQL schema, HTTP contract, and environment variables. Domain code imports neither NestJS nor Drizzle.

Use Drizzle with `pg` for data access. Use its query builder by default, small parameterized `sql` fragments for database time and intervals, and full SQL only where the builder cannot express a query. Never pass input to `sql.raw()`. Prisma was considered: it is better known and has more polished tooling, but the locking and cooldown queries would need raw SQL.

Keep reviewed SQL migrations and reuse the existing statements. Drizzle has its own migration history and no down migrations, so recreate local databases at cutover. The product is unreleased and has no deployed database, so there is no data to carry over.

Port behavior without changing it. `contract-tests/` checks the HTTP contract through a running API and does not depend on the implementation language. It must pass against Go before the port starts and against NestJS before Go is removed. Build in `backend-nest/`, then rename it to `backend/` when Go is deleted. The tag `go-final` marks the last Go version on `main`.

## What this replaces

- ADR 003: sqlc, goose, pgx, and testcontainers-go are replaced by Drizzle, Drizzle migrations, `pg`, and Testcontainers for Node.js. The module-owned schema, explicit migration step, database-generated IDs and timestamps, and constraint-based uniqueness stay.
- ADR 005: the standard library SMTP adapter is replaced by Nodemailer behind the same port. Token, transaction, timing, and delivery decisions stay.
- ADR 001, 002, and 004 stay. Money still needs exact integers: JavaScript `number` is exact only up to 2^53 - 1, so amounts need `bigint` or a checked safe-integer range when that work begins.

## Consequences

Two backends exist until cutover. During that time the Go version receives no new work, and no feature or contract change is made in either.

Differences between the platforms need explicit handling: `JSON.parse` accepts duplicate keys; string length counts UTF-16 units rather than code points; NestJS defaults POST responses to 201; Express answers 404 where Go answers 405; Node.js has no equivalent of Go context cancellation. Drizzle and Nodemailer errors can contain query parameters or server replies, so adapters must translate them before anything is logged.

These differences outside the documented contract were accepted:

- 404, 405, and malformed-URL responses use the standard JSON error body instead of plain text.
- `LOG_LEVEL` no longer accepts Go's numeric offsets such as `INFO+2`.
- `created_at` has millisecond rather than microsecond precision.
- Work continues, within its time limits, when a client disconnects. Go cancelled it.

The contract tests cannot observe everything. Password hash parameters, token hashing and expiry, resend races, rollback, and STARTTLS verification need their own tests in the new backend.
