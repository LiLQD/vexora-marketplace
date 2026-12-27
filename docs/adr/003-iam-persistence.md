# ADR 003: IAM persistence with PostgreSQL, sqlc, and goose

Status: Superseded by [ADR 006](006-nestjs-and-drizzle.md), which lists the decisions that stay

## Context

Registration must survive API restarts, enforce concurrent email uniqueness, and keep database dependencies outside domain/application code. Schema changes need a repeatable history for development and isolated integration tests.

## Decision

Use the module-owned `iam` schema, pgx/v5 pooling, sqlc-generated queries, and goose SQL migrations. Keep migrations and queries under the IAM PostgreSQL adapter. Run migrations explicitly before starting the API, using `iam.goose_db_version` for migration history. The migration command bootstraps the IAM namespace before goose creates its history table; down migrations retain this namespace and history. Pin sqlc and goose tool versions. Use Compose PostgreSQL locally and testcontainers-go PostgreSQL for tests.

PostgreSQL generates UUID v4 IDs and timestamps at insertion. A named unique constraint on canonical email is the concurrency authority. A single registration insert is atomic without an application-managed transaction. Map database records/errors inside the adapter.

## Consequences

SQL and schema remain reviewable and regeneration is reproducible. Database access is an explicit runtime prerequisite. Migrations require an operator step; startup never changes schema. Down migrations are for disposable development/test databases and can destroy data. Later modules own their migration history and schemas independently.
