COMPOSE := docker compose --env-file .env -f deployments/docker-compose.yml
SQLC := go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1

.PHONY: up down test test-integration test-race run migrate-up migrate-down migrate-status sqlc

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
