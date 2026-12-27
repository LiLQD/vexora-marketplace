# NestJS backend

The port of `backend/` described in [ADR 006](../docs/adr/006-nestjs-and-drizzle.md). It provides everything the Go backend does: the HTTP foundation, registration, and email verification. The Go backend stays until cutover.

From the repository root, with the variables from `.env.example` exported and PostgreSQL and Mailpit running (see [registration](../docs/registration.md) and [email verification](../docs/email-verification.md)):

```sh
make nest-install
make nest-check    # format, lint, type-check, test, build; needs Docker and openssl
make nest-migrate  # apply pending migrations to DATABASE_URL
make nest-run      # watch mode
```

The API checks the schema at startup and never migrates it. SQL files in `migrations/` are written and reviewed by hand; `schema.ts` only describes them for typed queries. To add one, create the file and append it to `meta/_journal.json` with a higher `when`. There are no down migrations. Use a separate database from the Go backend: each keeps its own migration history, so neither can adopt a schema created by the other.

Behavior matches the Go backend, with these differences outside the documented contract:

- 404, 405, and malformed-URL responses use the standard JSON error body instead of plain text.
- The framework writes a few extra startup log entries, in the same JSON format.
- `LOG_LEVEL` accepts `DEBUG`, `INFO`, `WARN`, and `ERROR`, without Go's numeric offsets such as `INFO+2`.
- `created_at` has millisecond rather than microsecond precision.
- Work continues if the client disconnects after sending a request, within the same time limits. Go cancels it.
