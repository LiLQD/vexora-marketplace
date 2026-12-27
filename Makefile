COMPOSE := docker compose --env-file .env -f deployments/docker-compose.yml
SQLC := go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1

.PHONY: up down test test-integration test-race contract-test nest-install nest-check nest-migrate nest-run run migrate-up migrate-down migrate-status sqlc

up:
	$(COMPOSE) up -d --wait --wait-timeout 90

down:
	$(COMPOSE) down

test:
	cd backend && go test ./...

test-integration:
	cd backend && go test -tags=integration ./...

test-race:
	cd backend && go test -race -tags=integration ./...

# See contract-tests/README.md for CONTRACT_TARGET and CONTRACT_TESTS.
CONTRACT_TARGET ?= go
CONTRACT_TESTS ?= 'tests/**/*.test.ts'
contract-test: export CONTRACT_TARGET := $(CONTRACT_TARGET)
contract-test:
	cd contract-tests && pnpm install --frozen-lockfile && pnpm typecheck && pnpm test $(CONTRACT_TESTS)

nest-install:
	cd backend-nest && pnpm install --frozen-lockfile

# Everything CI checks for the NestJS backend except the contract tests. Needs Docker.
nest-check: nest-install
	cd backend-nest && pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build

# Applies pending migrations to DATABASE_URL.
nest-migrate:
	cd backend-nest && pnpm migrate

nest-run:
	cd backend-nest && pnpm start:dev

run:
	cd backend && go run ./cmd/api

migrate-up:
	cd backend && go run ./cmd/migrate up

# Destructive: disposable development/test databases only.
migrate-down:
	cd backend && go run ./cmd/migrate down

migrate-status:
	cd backend && go run ./cmd/migrate status

sqlc:
	cd backend && $(SQLC) generate
