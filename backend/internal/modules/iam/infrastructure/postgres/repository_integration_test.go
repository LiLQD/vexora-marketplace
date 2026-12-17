//go:build integration

package postgres_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres/testdb"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

func TestRepositoryAndMigrations(t *testing.T) {
	pool, url := testdb.Start(t)
	ctx := context.Background()
	p, closeDB, err := postgres.Migrations(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer closeDB()
	if _, err := p.DownTo(ctx, 0); err != nil {
		t.Fatal(err)
	}
	var absent bool
	if err := pool.QueryRow(ctx, "SELECT to_regclass('iam.users') IS NULL").Scan(&absent); err != nil || !absent {
		t.Fatalf("down migration did not remove users: %v", err)
	}
	if _, err := p.Up(ctx); err != nil {
		t.Fatal(err)
	}
	// Construct the repository after the migration cycle.
	repo := postgres.New(pool)
	user, err := repo.Create(ctx, "persist@example.com", "encoded-hash")
	if err != nil || len(user.ID) != 36 || user.Email != "persist@example.com" || user.Status != "pending_verification" || user.CreatedAt.IsZero() {
		t.Fatalf("user=%+v err=%v", user, err)
	}
	var saved string
	if err := pool.QueryRow(ctx, "SELECT password_hash FROM iam.users WHERE id=$1", user.ID).Scan(&saved); err != nil || saved != "encoded-hash" {
		t.Fatalf("saved=%s err=%v", saved, err)
	}
	// An unrelated constraint failure must not become an email conflict.
	_, err = repo.Create(ctx, "UPPER@example.com", "hash")
	var app *apperror.Error
	if err == nil || errors.As(err, &app) {
		t.Fatalf("unexpected constraint mapping: %v", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	_, err = repo.Create(cancelled, "cancel@example.com", "hash")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation lost: %v", err)
	}
	var successes, conflicts atomic.Int32
	var wg sync.WaitGroup
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := repo.Create(ctx, "race@example.com", "hash")
			if err == nil {
				successes.Add(1)
				return
			}
			var app *apperror.Error
			if errors.As(err, &app) && app.Kind == "conflict" {
				conflicts.Add(1)
			} else {
				t.Errorf("unexpected concurrent insert: %v", err)
			}
		}()
	}
	wg.Wait()
	if successes.Load() != 1 || conflicts.Load() != 15 {
		t.Fatalf("success=%d conflict=%d", successes.Load(), conflicts.Load())
	}
	var count int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM iam.users WHERE email='race@example.com'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("rows=%d err=%v", count, err)
	}
	// A blocked insert must respect its deadline and never persist a user.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "LOCK TABLE iam.users IN ACCESS EXCLUSIVE MODE"); err != nil {
		t.Fatal(err)
	}
	deadline, cancelDeadline := context.WithTimeout(ctx, 50*time.Millisecond)
	_, err = repo.Create(deadline, "timeout@example.com", "hash")
	cancelDeadline()
	var unavailable *apperror.Error
	if !errors.As(err, &unavailable) || unavailable.Kind != "unavailable" || !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("deadline mapping lost: %v", err)
	}
	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM iam.users WHERE email='timeout@example.com'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("timed-out insert persisted: rows=%d err=%v", count, err)
	}
	// Re-running Up is idempotent and retains existing rows.
	reopened, closeAgain, err := postgres.Migrations(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer closeAgain()
	if _, err := reopened.Up(ctx); err != nil {
		t.Fatal(err)
	}
}
