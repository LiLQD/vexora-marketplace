COMPOSE := docker compose --env-file .env -f deployments/docker-compose.yml

.PHONY: up down install check migrate first-admin pay run contract-test

up:
	$(COMPOSE) up -d --wait --wait-timeout 90

down:
	$(COMPOSE) down

install:
	cd backend && pnpm install --frozen-lockfile

# Format, lint, types, unit and integration tests, and build. Needs Docker and openssl.
check: install
	cd backend && pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build

# Applies pending migrations to DATABASE_URL.
migrate:
	cd backend && pnpm migrate

# Makes the verified account EMAIL=... the first admin.
first-admin:
	cd backend && EMAIL="$$EMAIL" pnpm first-admin

# Plays the payment provider: PAYMENT=... AMOUNT=... and optionally STATUS=failed.
pay:
	cd backend && PAYMENT="$$PAYMENT" AMOUNT="$$AMOUNT" STATUS="$${STATUS:-succeeded}" pnpm --silent pay

run:
	cd backend && pnpm start:dev

# See contract-tests/README.md for CONTRACT_TESTS.
CONTRACT_TESTS ?= 'tests/**/*.test.ts'
contract-test: install
	cd contract-tests && pnpm install --frozen-lockfile && pnpm typecheck && pnpm test $(CONTRACT_TESTS)
