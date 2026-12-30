# Vexora Marketplace

The backend of a marketplace where many sellers share one storefront, like Shopee or Lazada. People open shops, publish products, buy from each other, pay, ship, get refunds, and write reviews. It is a modular monolith with Hexagonal architecture, in NestJS with strict TypeScript, PostgreSQL, and Drizzle. There is no frontend, and the bank is simulated.

**Start with the [walkthrough](docs/walkthrough.md)**: one purchase from an empty database to a paid seller, in about five minutes.

| Problem | How it is solved |
| --- | --- |
| Modules that could become services | Each has its own schema. There are no joins, foreign keys, or transactions across modules, and lint rejects imports past a module's `index.ts` ([ADR 014](docs/adr/014-module-boundaries.md)) |
| A crash halfway through a checkout | Every step can be repeated, and a cleanup finishes or undoes the rest ([ADR 022](docs/adr/022-checkout.md)) |
| Many buyers and the last item | Stock rows are locked in a fixed order while they are reserved, and a constraint refuses to oversell ([ADR 018](docs/adr/018-stock-reservations.md)) |
| Money sent twice | Fixed idempotency keys, signed provider messages, and a ledger that explains every balance ([ADR 025](docs/adr/025-payments.md), [026](docs/adr/026-refunds.md), [027](docs/adr/027-seller-wallet.md)) |
| Sessions that can be revoked at once | Opaque and stored hashed, not JWT ([ADR 008](docs/adr/008-sessions.md)) |
| Docs that match the API | Contract tests call the running API and compare it with [OpenAPI](docs/openapi.yaml) |

## Prerequisites

- Node.js 26 and pnpm
- Docker Engine and Docker Compose with `up --wait` support
- Make, and openssl for the tests
- Bash, curl, and jq for the walkthrough
- Available localhost ports 5432 (Postgres), 6379 (Redis), 1025 (Mailpit SMTP), and 8025 (Mailpit UI)

## Local setup

```sh
cp .env.example .env
make up
make install
set -a; . ./.env; set +a  # Bash or Zsh; the API does not load .env itself
make migrate
make run
```

Postgres and Redis publish ports only on `127.0.0.1`. Images use full patch version tags. If a port is occupied, startup reports an error. Free it, or choose another one in `.env` and change `DATABASE_URL` or `SMTP_ADDR` to match. The example credentials are for local development only.

```sh
make check          # Format, lint, type-check, test and build
make contract-test  # Check the HTTP API from outside; see contract-tests/README.md
make migrate        # Apply pending migrations to DATABASE_URL
make first-admin EMAIL=you@example.com  # Make a verified account the first admin
make run            # Start the API in watch mode
make pay PAYMENT=... AMOUNT=...  # Play the payment provider; see docs/paying.md
make down           # Stop services; preserve named volumes
```

Compose loads the root `.env` explicitly. Postgres data and Redis append-only data persist in named volumes across restarts. Changes to Postgres initialization credentials do not reconfigure an existing database volume.

## API

Follow [registration setup](docs/registration.md) to configure PostgreSQL and run migrations, then start the API with `make run`. Redis is not used by IAM. Check process liveness:

```sh
curl -i -H 'X-Request-ID: local-check' http://127.0.0.1:8080/healthz
```

`GET /healthz` returns HTTP 200 with `{"status":"ok"}`. It reports process liveness; it does not check database or Redis readiness. Unknown routes return 404 and unsupported methods return 405. `HEAD /healthz` is also supported.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `HTTP_ADDR` | `127.0.0.1:8080` | Listen address with numeric port (1–65535) |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARN`, or `ERROR` |
| `SHUTDOWN_TIMEOUT` | `10s` | Positive duration for draining active requests, such as `5s` or `1m30s` |
| `DATABASE_URL` | required | PostgreSQL connection URI; local example in `.env.example` |
| `DATABASE_MAX_CONNS` | `10` | Connection pool maximum, 1–100 |
| `PAYMENT_WEBHOOK_SECRET` | required | Shared with the payment provider, at least 32 characters; local example in `.env.example` |

SMTP settings are described in [email verification](docs/email-verification.md).

API configuration comes from exported environment variables; `make run` does not load `.env`. For example:

```sh
# DATABASE_URL and PAYMENT_WEBHOOK_SECRET must already be exported (see local setup).
HTTP_ADDR=127.0.0.1:9000 LOG_LEVEL=DEBUG SHUTDOWN_TIMEOUT=5s make run
```

Logs are JSON with UTC timestamps. Requests include method, path, status, duration (nanoseconds), and a `request_id`. The API preserves incoming `X-Request-ID` values of 1–128 ASCII letters, digits, dots, underscores, or hyphens; absent or invalid values get a UUID v4. The same ID is returned in the response header.

The server limits header reads to 5 seconds, full reads and writes to 15 seconds, and idle connections to 60 seconds. On SIGINT or SIGTERM, it stops accepting connections and drains active requests within `SHUTDOWN_TIMEOUT`, then force-closes remaining connections and exits with an error if the deadline expires. To send signals directly to the API process:

```sh
cd backend
pnpm build
node dist/main.js
```

## Layout

```text
backend/              # NestJS API; see backend/README.md
contract-tests/       # HTTP API tests that import no backend code
deployments/          # Docker Compose services
docs/                 # OpenAPI contract, feature guides, ADRs
```

## IAM

- [Approved eight-feature roadmap](docs/iam-roadmap.md)
- [Registration setup, security decisions, and tests](docs/registration.md)
- [Email verification with curl and Mailpit](docs/email-verification.md)
- [Login and sessions](docs/sessions.md)
- [Password change and recovery](docs/passwords.md)
- [Profile and email changes](docs/profile.md)
- [Platform roles](docs/roles.md)
- [Account lifecycle](docs/account-lifecycle.md)
- [OpenAPI contract](docs/openapi.yaml)

## Vendor

- [Roadmap](docs/vendor-roadmap.md)
- [Shop application](docs/shop-application.md)
- [Shop review](docs/shop-review.md)
- [Public shop](docs/public-shop.md)

## Catalog

- [Roadmap](docs/catalog-roadmap.md)
- [Products](docs/products.md)
- [Stock](docs/stock.md)
- [Categories](docs/categories.md)
- [Public catalog](docs/public-catalog.md)

## Cart

- [Cart](docs/cart.md)

## Order

- [Roadmap](docs/order-roadmap.md)
- [Checkout](docs/checkout.md)
- [Cancelling and expiry](docs/order-cancellation.md)
- [Fulfilment](docs/order-fulfilment.md)

## Payment

- [Roadmap](docs/payment-roadmap.md)
- [Paying](docs/paying.md)
- [Refunds](docs/refunds.md)
- [Seller wallet](docs/seller-wallet.md)

## Engagement

- [Roadmap](docs/engagement-roadmap.md)
- [Product reviews](docs/product-reviews.md)
- [Replies and moderation](docs/review-moderation.md)

## Architecture decisions

- [Money as int64 in VND](docs/adr/001-money-as-int64.md)
- [UUID identifiers and UTC timestamps](docs/adr/002-uuid-and-utc.md)
- [IAM persistence and migrations](docs/adr/003-iam-persistence.md)
- [Registration credentials and email identity](docs/adr/004-registration-credentials.md)
- [Verification transactions and delivery semantics](docs/adr/005-email-verification.md)
- [Move from Go to NestJS and Drizzle](docs/adr/006-nestjs-and-drizzle.md)
- [Choose the password when verifying the email](docs/adr/007-password-at-verification.md)
- [Opaque sessions in PostgreSQL](docs/adr/008-sessions.md)
- [Password change and recovery](docs/adr/009-password-change-and-recovery.md)
- [Email changes](docs/adr/010-email-changes.md)
- [Session management](docs/adr/011-session-management.md)
- [Platform roles](docs/adr/012-platform-roles.md)
- [Account lifecycle](docs/adr/013-account-lifecycle.md)
- [Module boundaries](docs/adr/014-module-boundaries.md)
- [Shop review](docs/adr/015-shop-review.md)
- [Public shop and suspension](docs/adr/016-public-shop.md)
- [Money in TypeScript, and products without variants](docs/adr/017-money-and-products.md)
- [Stock and reservations](docs/adr/018-stock-reservations.md)
- [Categories in one level](docs/adr/019-categories.md)
- [Public catalog across modules](docs/adr/020-public-catalog.md)
- [Cart without reservations](docs/adr/021-cart.md)
- [Checkout across modules](docs/adr/022-checkout.md)
- [Cancelling and expiry](docs/adr/023-order-expiry.md)
- [Fulfilment](docs/adr/024-order-fulfilment.md)
- [Paying through a provider](docs/adr/025-payments.md)
- [Refunds](docs/adr/026-refunds.md)
- [Seller wallet](docs/adr/027-seller-wallet.md)
- [Product reviews](docs/adr/028-product-reviews.md)
- [Replies and moderation](docs/adr/029-review-moderation.md)

## Evolution log

- PR 1: repository skeleton, local Postgres and Redis, and foundational ADRs.
- API foundation: environment configuration, JSON request logs, request IDs, liveness, and graceful shutdown.
- IAM registration: complete HTTP-to-PostgreSQL feature with Argon2id and isolated integration tests. Benchmarks deferred until IAM completion.
- IAM email verification: atomic token consumption and activation, bounded resend/abuse controls, SMTP behind a port, and local Mailpit flow.
- NestJS migration: the Go backend was ported behind language-independent contract tests, then removed. The tag `go-final` keeps the last Go version.
- Password at verification: only the mailbox owner can choose an account's password.
- IAM sessions: login, logout, and current user with revocable opaque sessions and a reusable route guard.
- IAM passwords: change and email recovery that end every earlier session, safe against simultaneous logins.
- IAM profile: display name, and email changes that prove access to the new mailbox and cannot be raced.
- IAM session management: list live sessions, end one, or end all others.
- IAM roles: an admin role with a reusable guard, a first-admin command, an audit log, and a last-admin rule that holds under concurrency.
- IAM account lifecycle: deactivation, suspension, and restoring, which take effect at once. This completes the eight IAM features.
- Vendor shop application: the second module, with its own schema and a lint rule that keeps it out of IAM's internals.
- Vendor shop review: admins decide about the exact version they read, with a paged queue and a history.
- Vendor public shop: a public page that follows the owner's account at once, and shop suspension. This completes the vendor module for v1.
- Catalog products: drafts and published products with exact VND prices.
- Catalog stock: quantities set by sellers, and reservations for orders that cannot oversell.
- Catalog categories: managed by admins, chosen by sellers, and needed to publish.
- Public catalog: published products by shop or category, hidden at once when a shop or account closes. This completes the catalog module for v1.
- Cart: the fourth module, with current prices, exact totals, and quantities that can be sent twice.
- Checkout: orders that survive a crash after any step, without a transaction across modules, and are placed once per `Idempotency-Key`.
- Order cancelling and expiry: unpaid and unfinished orders give their stock back, also after a crash halfway.
- Order fulfilment: sellers ship paid orders, which leave the stock exactly once, and buyers confirm the arrival. This completes the order module for v1.
- Paying: signed messages from a simulated provider confirm an order once, and money that cannot pay for it is never lost.
- Refunds: an order is never both shipped and refunded, and a repeated refund cannot pay twice.
- Seller wallet: every balance is explained by a ledger, and many withdrawals at once cannot overdraw it.
- Product reviews: only buyers who received a product can rate it, once each, and the average is never out of date.
- Replies and moderation: sellers answer reviews, and an admin can hide one without its buyer getting around it. This completes the engagement module and all modules of v1.

## License

[MIT](LICENSE)
