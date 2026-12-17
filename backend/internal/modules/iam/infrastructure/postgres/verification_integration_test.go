//go:build integration

package postgres_test

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres/testdb"
)

func TestVerificationTransactions(t *testing.T) {
	pool, _ := testdb.Start(t)
	repo := postgres.New(pool)
	ctx := context.Background()
	newUser := func(email string) {
		t.Helper()
		if _, err := repo.Create(ctx, email, "encoded-hash"); err != nil {
			t.Fatal(err)
		}
	}
	reserve := func(email string) [32]byte {
		t.Helper()
		_, digest := domain.NewVerificationToken()
		ok, err := repo.ReserveVerification(ctx, email, digest)
		if err != nil || !ok {
			t.Fatalf("reserve=%v err=%v", ok, err)
		}
		return digest
	}
	confirm := func(digest [32]byte, want bool) {
		t.Helper()
		ok, err := repo.ConfirmVerification(ctx, digest)
		if err != nil || ok != want {
			t.Fatalf("confirm=%v want=%v err=%v", ok, want, err)
		}
	}
	_, unknown := domain.NewVerificationToken()
	ok, err := repo.ReserveVerification(ctx, "unknown@example.com", unknown)
	if err != nil || ok {
		t.Fatalf("unknown reservation: %v %v", ok, err)
	}
	confirm(unknown, false)
	newUser("expired@example.com")
	expired := reserve("expired@example.com")
	if _, err := pool.Exec(ctx, "UPDATE iam.email_verifications SET created_at=clock_timestamp()-interval '31 minutes', expires_at=clock_timestamp()-interval '1 minute' WHERE token_hash=$1", expired[:]); err != nil {
		t.Fatal(err)
	}
	confirm(expired, false)
	newUser("resend@example.com")
	old := reserve("resend@example.com")
	_, cooldown := domain.NewVerificationToken()
	if ok, err := repo.ReserveVerification(ctx, "resend@example.com", cooldown); err != nil || ok {
		t.Fatalf("cooldown bypassed: %v %v", ok, err)
	}
	if _, err := pool.Exec(ctx, "UPDATE iam.email_verifications SET created_at=clock_timestamp()-interval '61 seconds' WHERE token_hash=$1", old[:]); err != nil {
		t.Fatal(err)
	}
	newer := reserve("resend@example.com")
	confirm(old, false)
	// Late failure bookkeeping must not invalidate the newer reservation.
	if err := repo.FinishVerificationDelivery(ctx, old, false); err != nil {
		t.Fatal(err)
	}
	confirm(newer, true)
	confirm(newer, false)
	var status string
	var verified bool
	if err := pool.QueryRow(ctx, "SELECT status, email_verified_at IS NOT NULL FROM iam.users WHERE email='resend@example.com'").Scan(&status, &verified); err != nil || status != "active" || !verified {
		t.Fatalf("activation missing: %s %v %v", status, verified, err)
	}
	if ok, err := repo.ReserveVerification(ctx, "resend@example.com", unknown); err != nil || ok {
		t.Fatalf("active account reserved: %v %v", ok, err)
	}
	newUser("failed@example.com")
	failed := reserve("failed@example.com")
	if err := repo.FinishVerificationDelivery(ctx, failed, false); err != nil {
		t.Fatal(err)
	}
	confirm(failed, false)
	retry := reserve("failed@example.com")
	confirm(retry, true)
	// Failure bookkeeping after confirmed possession cannot undo activation.
	if err := repo.FinishVerificationDelivery(ctx, retry, false); err != nil {
		t.Fatal(err)
	}
	var consumed bool
	if err := pool.QueryRow(ctx, "SELECT consumed_at IS NOT NULL AND delivery_state <> 'failed' FROM iam.email_verifications WHERE token_hash=$1", retry[:]).Scan(&consumed); err != nil || !consumed {
		t.Fatalf("confirmation undone: %v %v", consumed, err)
	}
	newUser("parallel@example.com")
	var reservations atomic.Int32
	var winner [32]byte
	var mu sync.Mutex
	var wg sync.WaitGroup
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, digest := domain.NewVerificationToken()
			ok, err := repo.ReserveVerification(ctx, "parallel@example.com", digest)
			if err != nil {
				t.Error(err)
			}
			if ok {
				reservations.Add(1)
				mu.Lock()
				winner = digest
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if reservations.Load() != 1 {
		t.Fatalf("concurrent reservations=%d", reservations.Load())
	}
	var confirmations atomic.Int32
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ok, err := repo.ConfirmVerification(ctx, winner)
			if err != nil {
				t.Error(err)
			}
			if ok {
				confirmations.Add(1)
			}
		}()
	}
	wg.Wait()
	if confirmations.Load() != 1 {
		t.Fatalf("concurrent confirmations=%d", confirmations.Load())
	}
	// Either confirmation wins first, or resend supersedes it; both cannot activate different tokens.
	for i := range 8 {
		email := fmt.Sprintf("mixed-%d@example.com", i)
		newUser(email)
		previous := reserve(email)
		if _, err := pool.Exec(ctx, "UPDATE iam.email_verifications SET created_at=clock_timestamp()-interval '61 seconds' WHERE token_hash=$1", previous[:]); err != nil {
			t.Fatal(err)
		}
		_, next := domain.NewVerificationToken()
		var replaced, confirmed bool
		wg.Add(2)
		go func() {
			defer wg.Done()
			var err error
			replaced, err = repo.ReserveVerification(ctx, email, next)
			if err != nil {
				t.Error(err)
			}
		}()
		go func() {
			defer wg.Done()
			var err error
			confirmed, err = repo.ConfirmVerification(ctx, previous)
			if err != nil {
				t.Error(err)
			}
		}()
		wg.Wait()
		if replaced == confirmed {
			t.Fatalf("inconsistent resend/confirm result replaced=%v confirmed=%v", replaced, confirmed)
		}
		if replaced {
			confirm(previous, false)
			confirm(next, true)
		} else {
			confirm(next, false)
		}
	}
	// Activation failure rolls back token consumption in the same transaction.
	newUser("rollback@example.com")
	rollback := reserve("rollback@example.com")
	if _, err := pool.Exec(ctx, `CREATE FUNCTION iam.reject_activation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.email='rollback@example.com' THEN RAISE EXCEPTION 'injected activation failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_activation BEFORE UPDATE ON iam.users FOR EACH ROW EXECUTE FUNCTION iam.reject_activation()`); err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.ConfirmVerification(ctx, rollback); err == nil || ok {
		t.Fatalf("failed activation committed: %v %v", ok, err)
	}
	if _, err := pool.Exec(ctx, "DROP TRIGGER reject_activation ON iam.users; DROP FUNCTION iam.reject_activation()"); err != nil {
		t.Fatal(err)
	}
	confirm(rollback, true)
}
