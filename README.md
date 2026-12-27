# Vexora Marketplace

Multi-vendor marketplace planned as a modular monolith with Hexagonal architecture. The backend is currently Go and is [moving to NestJS](docs/adr/006-nestjs-and-drizzle.md).

The repository includes local infrastructure and a runnable HTTP API foundation. IAM registration and email verification are available through HTTP with PostgreSQL persistence and local Mailpit delivery.

## Prerequisites

- Go 1.27.5 (matches the installed toolchain used to initialize this module)
- Docker Engine and Docker Compose with `up --wait` support
- Make
- Available localhost ports 5432 (Postgres), 6379 (Redis), 1025 (Mailpit SMTP), and 8025 (Mailpit UI)

## Local setup

```sh
cp .env.example .env
make up
```

Postgres and Redis publish ports only on `127.0.0.1`. Images use full patch version tags. If a port is occupied, startup reports an error; free the port or explicitly edit `.env` before retrying. The example credentials are for local development only.

```sh
make test   # Run Go tests
make nest-check     # Lint, type-check, test and build the NestJS port
make contract-test  # Check the HTTP API from outside; see contract-tests/README.md
make run    # Start API after exporting DATABASE_URL and applying migrations
make down   # Stop services; preserve named volumes
```

Compose loads the root `.env` explicitly. Postgres data and Redis append-only data persist in named volumes across restarts. Changes to Postgres initialization credentials do not reconfigure an existing database volume.

## API

Follow [registration setup](docs/registration.md) to configure PostgreSQL and run migrations, then start the API with `make run`. Redis is not used by IAM. Check process liveness:

```sh
curl -i -H 'X-Request-ID: local-check' http://127.0.0.1:8080/healthz
```

`GET /healthz` returns HTTP 200 with `{"status":"ok"}`. It reports process liveness; it does not check database or Redis readiness. Unknown routes return 404 and unsupported health methods return 405. `HEAD /healthz` is also supported.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `HTTP_ADDR` | `127.0.0.1:8080` | Listen address with numeric port (1–65535) |
| `LOG_LEVEL` | `INFO` | Standard slog level, such as DEBUG, INFO, WARN, ERROR |
| `SHUTDOWN_TIMEOUT` | `10s` | Positive Go duration for draining active requests |
| `DATABASE_URL` | required | PostgreSQL connection URI; local example in `.env.example` |
| `DATABASE_MAX_CONNS` | `10` | Connection pool maximum, 1–100 |

API configuration comes from exported environment variables; `make run` does not load `.env`. For example:

```sh
# DATABASE_URL must already be exported (see registration setup).
HTTP_ADDR=127.0.0.1:9000 LOG_LEVEL=DEBUG SHUTDOWN_TIMEOUT=5s make run
```

Logs are JSON with UTC timestamps. Requests include method, path, status, duration (nanoseconds), and a `request_id` taken from context. The API preserves incoming `X-Request-ID` values of 1–128 ASCII letters, digits, dots, underscores, or hyphens; absent or invalid values get a UUID v4. The same ID is returned in the response header. Future request-scoped code must pass the request context to logging calls to retain it.

The server limits header reads to 5 seconds, full reads and writes to 15 seconds, and idle connections to 60 seconds. On SIGINT or SIGTERM, it stops accepting connections and drains active requests within `SHUTDOWN_TIMEOUT`, then force-closes remaining connections and exits with an error if the deadline expires. To send signals directly to the API process:

```sh
cd backend
go build -o bin/api ./cmd/api
./bin/api
```

## Layout

```text
backend/
  go.mod
  cmd/api/main.go
  cmd/migrate/        # explicit goose migrations
  internal/modules/iam/  # complete registration vertical slice
  internal/shared/    # configuration, database pool, logging, HTTP, errors
deployments/docker-compose.yml
backend-nest/         # NestJS port in progress
contract-tests/       # language-independent HTTP API tests
docs/adr/
Makefile
```

## IAM

- [Approved eight-feature roadmap](docs/iam-roadmap.md)
- [Registration setup, security decisions, and tests](docs/registration.md)
- [Email verification with curl and Mailpit](docs/email-verification.md)
- [OpenAPI contract](docs/openapi.yaml)

## Architecture decisions

- [Money as int64 in VND](docs/adr/001-money-as-int64.md)
- [UUID identifiers and UTC timestamps](docs/adr/002-uuid-and-utc.md)
- [IAM persistence and migrations](docs/adr/003-iam-persistence.md)
- [Registration credentials and email identity](docs/adr/004-registration-credentials.md)
- [Verification transactions and delivery semantics](docs/adr/005-email-verification.md)
- [Move from Go to NestJS and Drizzle](docs/adr/006-nestjs-and-drizzle.md)

## Evolution log

- PR 1: repository skeleton, local Postgres and Redis, and foundational ADRs.
- API foundation: environment configuration, JSON request logs, request IDs, liveness, and graceful shutdown.
- IAM registration: complete HTTP-to-PostgreSQL feature with goose, sqlc, Argon2id, and isolated integration tests. Benchmarks deferred until IAM completion.
- IAM email verification: atomic token consumption and activation, bounded resend/abuse controls, SMTP behind a port, and local Mailpit flow.
