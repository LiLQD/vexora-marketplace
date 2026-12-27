# Email verification

Feature 2 of the [approved IAM roadmap](iam-roadmap.md). Complete local flow: register through HTTP, request verification, receive the message in Mailpit, submit its token through HTTP, and confirm the persisted account is active. No frontend, login, session, queue, outbox, Redis, or benchmark is included.

## Run locally

Use the existing Compose PostgreSQL and Mailpit services. Keep an existing `.env`; copy `.env.example` only for initial setup. Add the new SMTP/Mailpit settings from the example if needed.

```sh
set -a
. ./.env
set +a
docker compose --env-file .env -f deployments/docker-compose.yml up -d --wait postgres mailpit
make migrate-up
make migrate-status
make run
```

The API checks the verification schema before listening. SMTP connectivity is checked per delivery, so a temporary SMTP outage does not prevent registration or API startup. The API does not automatically load `.env`.

| Setting | Local default | Purpose |
| --- | --- | --- |
| `SMTP_ADDR` | `127.0.0.1:1025` | SMTP host and port |
| `SMTP_FROM` | `no-reply@vexora.local` | Plain sender address, without a display name |
| `SMTP_TLS` | `none` | `none` for loopback without credentials; `starttls` for remote SMTP |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | empty | Configure together; credentials require STARTTLS |
| `MAILPIT_SMTP_PORT` | `1025` | Published local SMTP port |
| `MAILPIT_HTTP_PORT` | `8025` | Published local UI/API port |

Both Mailpit ports bind to `127.0.0.1` only. Changing MAILPIT_SMTP_PORT also requires updating SMTP_ADDR. Mailpit is a development inbox, not a production email delivery provider. Remote SMTP requires verified STARTTLS with TLS 1.2 or newer. Configuration and provider errors never include credential values. Do not enable SMTP protocol debugging or log message bodies.

## Curl / Mailpit walkthrough

Run these from a second terminal:

```sh
curl -i http://127.0.0.1:8080/api/v1/iam/registrations \
  -H 'Content-Type: application/json' \
  --data '{"email":"buyer@example.com","password":"a sufficiently long passphrase"}'

curl -i http://127.0.0.1:8080/api/v1/iam/email-verifications \
  -H 'Content-Type: application/json' \
  -H 'X-Request-ID: verification-example' \
  --data '{"email":"buyer@example.com"}'
```

Registration returns 201. The verification request returns 202 with:

```json
{"message":"If this account is eligible, a verification email will be sent"}
```

Open **http://127.0.0.1:8025**, select the verification email, and copy the 43-character token. It is delivered in the message body; no token is returned by the API or written to its logs. Only confirm an account you registered yourself.

In Bash, read it without putting the literal token in shell history:

```sh
read -r -s -p 'Token from Mailpit: ' verification_token
curl -i http://127.0.0.1:8080/api/v1/iam/email-verifications/confirm \
  -H 'Content-Type: application/json' \
  -H 'X-Request-ID: confirmation-example' \
  --data "{\"token\":\"${verification_token}\"}"
unset verification_token
```

Expect `200 {"message":"Email verified"}`. Confirming that token again returns 422 with `invalid_verification_token`. The same error covers expired, failed, and superseded tokens. In Postman, use the same URLs and raw JSON request bodies; paste the token into the `token` field.

Inspect only public account state:

```sh
docker compose --env-file .env -f deployments/docker-compose.yml exec postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT email, status, email_verified_at FROM iam.users;"'
```

The account is `active`, with a verification timestamp. This persists across API restarts; authentication is feature 3 and is not available yet.

## Token lifecycle and concurrency

- Generate 32 cryptographically secure random bytes; encode using unpadded base64url. Store SHA-256 of that canonical encoded token, never the raw value. Expiry is exactly 30 minutes after reservation, using database time.
- Keep one current token row per user. Reserve while holding the user row lock, commit, then send SMTP. A successful resend reservation immediately supersedes the previous token. Concurrent requests serialize; only one can reserve within the 60-second cooldown.
- Known pending accounts, unknown accounts, active accounts, and cooldown-suppressed requests receive the same 202 body. Request syntax errors still return 400/413/415/422; rate limits return 429; global request capacity returns 503.
- Confirm by finding the owner, locking that user, then re-checking the current token hash, expiry, state, and consumption before consuming it and activating the user in the same PostgreSQL transaction. Concurrent confirmations have exactly one winner.
- Sending and sent tokens can confirm. If a recipient acts before success bookkeeping completes, proof of token possession still works. Failed tokens cannot confirm. Late delivery bookkeeping affects only the matching current unconsumed token and cannot undo activation or invalidate a newer token.
- SMTP never runs inside a transaction. Failed SMTP delivery marks its attempt failed and clears the cooldown for an immediate retry. Failure attempts still count toward IP/email abuse limits. If cleanup cannot reach PostgreSQL, retry becomes possible after the original 60-second reservation cooldown.

## Abuse controls and timing

Verification requests allow 10 attempts/minute/peer IP and 5/hour/normalized email. Confirmation allows 20 attempts/minute/peer IP. Each limiter tracks at most 10,000 keys; at capacity the oldest window is evicted, so filling the table cannot block other addresses or peers. Eviction can reset an old quota early; the 60-second database cooldown still limits successful sends per account. Email keys are hashed in limiter memory. Forwarded headers are ignored. Limits are per process and reset on restart; a reverse proxy shares its peer IP until a trusted-proxy policy is explicitly added. Because requests are unauthenticated, an attacker can exhaust an email address's local request quota and temporarily suppress legitimate resends.

At most 16 email-request handlers can be in flight. For valid, admitted requests, processing has a two-second deadline; detached delivery bookkeeping has a 500ms deadline. Responses wait until a random 3–3.25 second floor after body validation, including unknown accounts and provider failures. Cancellation interrupts processing/padding. This reduces normal timing differences; it does not guarantee constant network timing under scheduling delays, outages, or overload. Registration already intentionally reveals duplicate emails.

Failed requests still return the generic 202. The warning log includes only a fixed `stage`: `reserve` (database), `delivery` (SMTP), `finish` (bookkeeping), `delivery_and_finish`, or `other`. Confirmation returns 503 `database_unavailable` when PostgreSQL is unreachable.

## V1 security and reliability limits

There is no atomic commit across PostgreSQL and SMTP, no durable delivery worker, and no automatic retry. A crash after reservation can lose the email; the caller can retry after the cooldown. An SMTP server may accept a message but lose its acknowledgement; failure handling can invalidate a delivered token. A resend invalidates the older token immediately even if its own delivery fails. Success-bookkeeping failure leaves a sending token confirmable until expiry or replacement. SMTP acceptance does not guarantee arrival in the recipient's inbox. A generic 202 does not promise successful delivery; inspect the local Mailpit inbox and safe operational warning logs.

Verification proves mailbox possession, not who chose the account password. Ignore unsolicited verification emails. Pre-registration/account pre-hijacking and password recovery require review before a public production login launch; this feature does not silently change credentials. No privileged actions or sessions are issued here.

Mailpit necessarily stores raw tokens inside captured messages. Keep it local, restrict workstation access, and clear test messages when finished. Production delivery remains behind the EmailSender interface and requires separate operational validation. Tests never send messages to external recipients.

Goose down migration 2 drops verification tokens and resets active users to pending verification; it is destructive and intended only for disposable databases. The existing migration 1 is unchanged.

## Tests and references

Run `make test`, `make test-integration`, and `make test-race`; Docker is required for isolated PostgreSQL and Mailpit integration tests. The documented `IAM_TEST_HOST_NETWORK=1 TESTCONTAINERS_RYUK_DISABLED=true` test fallback still applies to Linux hosts lacking bridge/veth support. Tests terminate their own containers.

Coverage includes invalid/expired/consumed/superseded/failed tokens, concurrent issuance and confirmation, resend-versus-confirm races, transactional rollback, SMTP failures and retries, absence of a DB lock during SMTP, generic responses/padding, slow uploads, cancellation, SMTP certificate verification, and token-free logs. No lint target is configured. Benchmarks remain deferred until IAM completion.

- [API contract](openapi.yaml)
- [ADR 005](adr/005-email-verification.md)
- [OWASP email verification](https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html)
- [Mailpit Docker documentation](https://mailpit.axllent.org/docs/install/docker/)
