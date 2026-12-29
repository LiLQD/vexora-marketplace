# Contract tests

These tests check the running HTTP API from the outside and import no backend code. One step uses the test database directly, because the API cannot do it yet: marking an order as paid. They verified that the NestJS port matched the original Go backend. Every JSON response to a documented POST, PUT, or PATCH operation is also validated against [`docs/openapi.yaml`](../docs/openapi.yaml). See [ADR 006](../docs/adr/006-nestjs-and-drizzle.md) for the background.

Requires Linux, Docker, Node.js 26, and pnpm. From the repository root:

```sh
make contract-test
```

Each test file builds the backend and starts its own API, PostgreSQL, and Mailpit on random loopback ports, then removes them. Your development database and `.env` are not used. If the run is killed abruptly, remove leftovers with:

```sh
docker ps -aq --filter label=vexora.contract-tests=1 | xargs -r docker rm -fv
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `CONTRACT_TESTS` | every file | Test files to run, relative to `contract-tests/` |
| `IAM_TEST_HOST_NETWORK` | unset | Set to `1` on Linux hosts without bridge/veth support |

Rate limits are per peer address, so each request uses a new `127.10.x.x` source address unless a test chooses one. This is why the suite needs Linux.
