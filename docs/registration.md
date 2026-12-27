# Registration

The first approved IAM feature creates an account through the running API and persists it in PostgreSQL. See [OpenAPI](openapi.yaml) for the contract and [the approved roadmap](iam-roadmap.md) for all eight feature boundaries. Registration takes only an email. It does not set a password, issue a session, or send email automatically. The owner of the mailbox chooses the password in the next step: request verification through the [email verification flow](email-verification.md).

## Local development

Use the existing Compose PostgreSQL service. Redis is not required by IAM.

```sh
cp .env.example .env  # first setup only; keep an existing .env
# Ensure DATABASE_URL in an existing .env matches its POSTGRES_* settings.
# The example uses local-only credentials and sslmode=disable.
set -a
. ./.env
set +a
docker compose --env-file .env -f deployments/docker-compose.yml up -d --wait postgres
make install
make migrate
make run
```

`.env` is not automatically loaded by the API or Make. `DATABASE_URL` is required. Changing POSTGRES_PORT or credentials requires updating DATABASE_URL too. Percent-encode special characters in URI credentials. API startup checks connectivity and the required IAM columns; apply migrations explicitly before starting. The runtime pool defaults to 10 connections (`DATABASE_MAX_CONNS`, range 1–100), has a 5-second connection timeout, and each registration query has a 5-second deadline.

In another terminal:

```sh
curl -i http://127.0.0.1:8080/api/v1/iam/registrations \
  -H 'Content-Type: application/json' \
  -H 'X-Request-ID: registration-example' \
  --data '{"email":"Buyer@example.com"}'
```

Expect 201 and only `id`, canonical `email`, `status: pending_verification`, and UTC `created_at`. Repeating the email returns 409. Account existence is intentionally observable. Stop/restart the API; the same email still returns 409. Inspect persistence without selecting password hashes:

```sh
docker compose --env-file .env -f deployments/docker-compose.yml exec postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT id, email, status, created_at FROM iam.users;"'
```

`make migrate` applies the SQL files in `backend/migrations/iam` and records them in `iam.drizzle_migrations`. Running it again changes nothing. There are no down migrations. To start over, delete the local volumes, which **destroys all local PostgreSQL and Redis data**:

```sh
docker compose --env-file .env -f deployments/docker-compose.yml down --volumes
```

## Input and security

- Accept exactly one JSON object with an email string. Reject unknown/duplicate fields, nulls, trailing data, invalid UTF-8, and bodies over 4096 bytes. A missing email produces a validation error.
- Normalize email by trimming surrounding whitespace and lowercasing the whole address. ASCII addresses only, at most 254 bytes total and 64 in the local part; no display names, comments, quoted local parts, or IP-literal hosts.
- Passwords are chosen when [verifying the email](email-verification.md), so nobody can set one for a mailbox they cannot read ([ADR 007](adr/007-password-at-verification.md)). They are 15–128 Unicode code points; preserve spaces and bytes. The versioned, original curated blocklist lives in `backend/src/modules/iam/domain/common-passwords.ts`; it is a small baseline, not a comprehensive breached-password corpus.
- Hash with Argon2id v19, m=19456 KiB, t=2, p=1, random 16-byte salt, and 32-byte output. Store PHC encoding only. At most two concurrent hashes per process; overload returns 503.
- Five attempts per minute per peer IP using fixed windows, with at most 10,000 tracked peers. At capacity the oldest window is evicted, so a full table never rejects new peers. Forwarded headers are ignored. This per-process limiter resets on restart; behind a reverse proxy all requests share its peer IP until an explicit trusted-proxy policy is added.
- Errors use JSON `{ "error": { "code", "message", "request_id", "fields"? } }`. Input errors are 400/413/415/422, duplicates 409, throttling 429, temporary failures 503, and unexpected failures 500. 429/503 include Retry-After. See OpenAPI for codes.
- Request IDs reach response headers and contextual request logs. Never log request bodies, passwords, hashes, or DATABASE_URL. Use HTTPS outside local development.

## Verification

```sh
make check          # format, lint, types, unit and integration tests, build
make contract-test  # the running API against docs/openapi.yaml
```

Application tests use fake repositories. Integration tests use the real migrations and hashing with an isolated `postgres:18.1` container, never the local development database. Concurrent tests cover uniqueness and duplicate HTTP requests. Docker failures fail tests rather than skip them. GitHub Actions runs both commands on every pull request.

k6 and performance measurements are deferred until all eight IAM features are complete, as approved by the owner.
