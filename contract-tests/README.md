# Contract tests

These tests check the HTTP API from the outside, so the same suite can run against the Go and NestJS backends. Every JSON response to a documented POST operation is also validated against [`docs/openapi.yaml`](../docs/openapi.yaml). See [ADR 006](../docs/adr/006-nestjs-and-drizzle.md) for the background.

Requires Linux, Docker, Node.js 26, pnpm, and the toolchain of the backend under test. From the repository root:

```sh
make contract-test
```

The NestJS backend is being ported, so only the foundation and registration tests apply to it so far. Install its dependencies first with `make nest-install`:

```sh
make contract-test CONTRACT_TARGET=nest CONTRACT_TESTS='tests/foundation.test.ts tests/registration.test.ts'
```

Each test file builds the backend and starts its own API, PostgreSQL, and Mailpit on random loopback ports, then removes them. Your development database and `.env` are not used. If the run is killed abruptly, remove leftovers with:

```sh
docker ps -aq --filter label=vexora.contract-tests=1 | xargs -r docker rm -fv
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `CONTRACT_TARGET` | `go` | Backend to test: `go` or `nest` |
| `CONTRACT_TESTS` | every file | Test files to run, relative to `contract-tests/` |
| `IAM_TEST_HOST_NETWORK` | unset | Set to `1` on Linux hosts without bridge/veth support |

Rate limits are per peer address, so each request uses a new `127.10.x.x` source address unless a test chooses one. This is why the suite needs Linux.
