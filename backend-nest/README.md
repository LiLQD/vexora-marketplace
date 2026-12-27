# NestJS backend

The port of `backend/` described in [ADR 006](../docs/adr/006-nestjs-and-drizzle.md). It currently provides the HTTP foundation: configuration, JSON logs, request IDs, error responses, `/healthz`, timeouts, and graceful shutdown. IAM features are still served by the Go backend.

From the repository root, with the variables from `.env.example` exported:

```sh
make nest-install
make nest-check   # format, lint, type-check, test, build
make nest-run     # watch mode
```

`DATABASE_URL` is validated but not used until registration is ported.

Behavior matches the Go backend, with these differences outside the documented contract:

- 404, 405, and malformed-URL responses use the standard JSON error body instead of plain text.
- The framework writes a few extra startup log entries, in the same JSON format.
- `LOG_LEVEL` accepts `DEBUG`, `INFO`, `WARN`, and `ERROR`, without Go's numeric offsets such as `INFO+2`.
