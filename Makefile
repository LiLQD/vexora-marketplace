COMPOSE := docker compose --env-file .env -f deployments/docker-compose.yml

.PHONY: up down test run

up:
	$(COMPOSE) up -d --wait --wait-timeout 90

down:
	$(COMPOSE) down

test:
	cd backend && go test ./...

run:
	cd backend && go run ./cmd/api
