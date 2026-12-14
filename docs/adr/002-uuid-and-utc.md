# ADR 002: UUID identifiers and UTC timestamps

Status: Accepted

## Context

Modules need identifiers that can be generated independently and timestamps that remain unambiguous across deployments and time zones.

## Decision

Use UUIDs for entity identifiers and UTC for stored and exchanged timestamps. Future PostgreSQL schemas should use `UUID` and `TIMESTAMPTZ`; normalize application timestamps to UTC and serialize them using RFC 3339 with a UTC offset. Convert to local time only for display.

## Consequences

UUIDs avoid a central sequence but use more storage than integer identifiers and can affect index locality. Timestamp input must include a time zone. UUID version and library selection are deferred until a module needs them; no dependency or shared implementation is added here.
