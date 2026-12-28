# ADR 001: Money as int64 in VND

Status: Accepted. Backend language changed by [ADR 006](006-nestjs-and-drizzle.md); [ADR 017](017-money-and-products.md) decides the TypeScript representation.

## Context

Marketplace amounts need exact arithmetic. Floating point can introduce rounding errors, and the initial currency is VND with no fractional amounts.

## Decision

Represent money as Go `int64` values in whole VND. Future persistence should use PostgreSQL `BIGINT`. Do not use floating point for monetary calculations.

## Consequences

Amounts are exact within the signed 64-bit range. Future domain logic must validate amounts and guard arithmetic against overflow. Fractional currencies or currency conversion require a separate decision; this skeleton adds no money implementation.
