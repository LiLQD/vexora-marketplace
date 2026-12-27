package postgres

import (
	"context"
	"errors"
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestUnavailable(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
		want bool
	}{
		{"deadline", context.DeadlineExceeded, true},
		{"closed connection", net.ErrClosed, true},
		{"connection exception", &pgconn.PgError{Code: "08006"}, true},
		{"admin shutdown", &pgconn.PgError{Code: "57P01"}, true},
		{"starting up", &pgconn.PgError{Code: "57P03"}, true},
		{"check violation", &pgconn.PgError{Code: "23514"}, false},
		{"raised exception", &pgconn.PgError{Code: "P0001"}, false},
		{"other", errors.New("other"), false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := unavailable(fmt.Errorf("wrapped: %w", tt.err)); got != tt.want {
				t.Fatalf("unavailable=%v want=%v", got, tt.want)
			}
		})
	}
}

func TestConfirmVerificationDatabaseDown(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, "postgres://test@"+address+"/test?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	confirmed, err := New(pool).ConfirmVerification(ctx, [32]byte{})
	var app *apperror.Error
	if confirmed || !errors.As(err, &app) || app.Kind != "unavailable" || app.Code != "database_unavailable" || app.Cause == nil {
		t.Fatalf("confirmed=%v err=%v", confirmed, err)
	}
}
