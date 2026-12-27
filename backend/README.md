# Backend

NestJS 12 modular monolith on Node.js 26, with PostgreSQL through Drizzle. Setup is in the [root README](../README.md).

```text
migrations/<module>/   # reviewed SQL and its journal
src/modules/<module>/  # domain, application, infrastructure, delivery
src/shared/            # configuration, database, logging, HTTP, errors
src/main.ts            # API entry point
src/migrate.ts         # migration entry point
```

`make check` runs everything. For a faster loop, use `pnpm test` (unit tests) or `pnpm test:integration` (needs Docker) from this directory.

## Migrations

The API checks the schema at startup and never migrates it. SQL files are written and reviewed by hand; `schema.ts` only describes them for typed queries. To add one, create the file and append it to `meta/_journal.json` with a higher `when`. There are no down migrations.
