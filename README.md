# Vexora Marketplace

Multi-vendor marketplace planned as a Go modular monolith with Hexagonal architecture.

This PR establishes the repository skeleton and local infrastructure. The API entrypoint is empty and exits immediately.

## Prerequisites

- Go 1.27.5 (matches the installed toolchain used to initialize this module)
- Docker Engine and Docker Compose with `up --wait` support
- Make
- Available localhost ports 5432 (Postgres) and 6379 (Redis)

## Local setup

```sh
cp .env.example .env
make up
```

Postgres and Redis publish ports only on `127.0.0.1`. Images use full patch version tags. If a port is occupied, startup reports an error; free the port or explicitly edit `.env` before retrying. The example credentials are for local development only.

```sh
make test   # Go package checks; no tests exist yet
make run    # Empty API entrypoint; exits immediately
make down   # Stop services; preserve named volumes
```

Compose loads the root `.env` explicitly. Postgres data and Redis append-only data persist in named volumes across restarts. Changes to Postgres initialization credentials do not reconfigure an existing database volume.

## Layout

```text
backend/
  go.mod
  cmd/api/main.go
deployments/docker-compose.yml
docs/adr/
Makefile
```

## Architecture decisions

- [Money as int64 in VND](docs/adr/001-money-as-int64.md)
- [UUID identifiers and UTC timestamps](docs/adr/002-uuid-and-utc.md)

## Evolution log

- PR 1: repository skeleton, local Postgres and Redis, and foundational ADRs.
