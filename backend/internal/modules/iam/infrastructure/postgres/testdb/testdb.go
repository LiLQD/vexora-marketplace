//go:build integration

package testdb

import (
	"context"
	"fmt"
	"net"
	"os"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/database"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/moby/moby/api/types/container"
	"github.com/testcontainers/testcontainers-go"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
	"github.com/testcontainers/testcontainers-go/wait"
)

func Start(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	opts := []testcontainers.ContainerCustomizer{tcpostgres.WithDatabase("iam_test"), tcpostgres.WithUsername("iam_test"), tcpostgres.WithPassword("isolated_test_only"), tcpostgres.BasicWaitStrategies()}
	hostURL := ""
	if os.Getenv("IAM_TEST_HOST_NETWORK") == "1" {
		// Linux-only opt-in for hosts whose bridge/veth support is unavailable.
		// Still use a fresh container/database and loopback-only random port.
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port := listener.Addr().(*net.TCPAddr).Port
		listener.Close()
		hostURL = fmt.Sprintf("postgres://iam_test:isolated_test_only@127.0.0.1:%d/iam_test?sslmode=disable", port)
		opts = []testcontainers.ContainerCustomizer{tcpostgres.WithDatabase("iam_test"), tcpostgres.WithUsername("iam_test"), tcpostgres.WithPassword("isolated_test_only"), testcontainers.WithHostConfigModifier(func(config *container.HostConfig) { config.NetworkMode = "host" }), testcontainers.WithCmd("postgres", "-p", fmt.Sprint(port), "-c", "listen_addresses=127.0.0.1"), testcontainers.WithWaitStrategy(wait.ForLog("database system is ready to accept connections").WithOccurrence(2))}
	}
	container, err := tcpostgres.Run(ctx, "postgres:18.1", opts...)
	if err != nil {
		t.Fatalf("start isolated PostgreSQL (Docker is required): %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := container.Terminate(cleanupCtx); err != nil {
			t.Errorf("terminate PostgreSQL: %v", err)
		}
	})
	url := hostURL
	if url == "" {
		url, err = container.ConnectionString(ctx, "sslmode=disable")
	}
	if err != nil {
		t.Fatal(err)
	}
	migrations, closeDB, err := postgres.Migrations(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.Up(ctx); err != nil {
		closeDB()
		t.Fatal(err)
	}
	closeDB()
	pool, err := database.Open(ctx, url, 10)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool, url
}
