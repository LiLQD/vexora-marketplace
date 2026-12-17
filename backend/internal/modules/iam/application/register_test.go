package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

type fakeUsers struct {
	create func(context.Context, string, string) (domain.User, error)
}

func (f fakeUsers) Create(ctx context.Context, email, hash string) (domain.User, error) {
	return f.create(ctx, email, hash)
}

type fakePasswords struct {
	hash func(context.Context, string) (string, error)
}

func (f fakePasswords) Hash(ctx context.Context, p string) (string, error) { return f.hash(ctx, p) }
func TestRegister(t *testing.T) {
	for _, name := range []string{"success", "validation", "hash failure", "repository failure", "duplicate", "cancellation"} {
		t.Run(name, func(t *testing.T) {
			failure := errors.New("adapter failed")
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if name == "cancellation" {
				cancel()
			}
			hashCalls, repoCalls := 0, 0
			users := fakeUsers{func(got context.Context, email, hash string) (domain.User, error) {
				repoCalls++
				if got != ctx || email != "buyer@example.com" || hash != "encoded-hash" {
					t.Fatal("context, canonical email, or hash was not propagated")
				}
				if name == "repository failure" {
					return domain.User{}, failure
				}
				if name == "duplicate" {
					return domain.User{}, &apperror.Error{Kind: "conflict", Code: "email_exists", Message: "duplicate"}
				}
				return domain.User{ID: "id", Email: email, Status: "pending_verification", CreatedAt: time.Now().UTC()}, nil
			}}
			passwords := fakePasswords{func(got context.Context, p string) (string, error) {
				hashCalls++
				if got != ctx || p != "a unique long passphrase" {
					t.Fatal("password/context changed")
				}
				if name == "hash failure" {
					return "", failure
				}
				return "encoded-hash", nil
			}}
			email := " Buyer@EXAMPLE.COM "
			if name == "validation" {
				email = "invalid"
			}
			user, err := NewRegister(users, passwords).Execute(ctx, email, "a unique long passphrase")
			switch name {
			case "success":
				if err != nil || user.Email != "buyer@example.com" || repoCalls != 1 || hashCalls != 1 {
					t.Fatalf("user=%+v err=%v", user, err)
				}
			case "validation":
				var app *apperror.Error
				if !errors.As(err, &app) || app.Kind != "validation" || hashCalls != 0 || repoCalls != 0 {
					t.Fatalf("err=%v calls=%d/%d", err, hashCalls, repoCalls)
				}
			case "hash failure":
				if !errors.Is(err, failure) || repoCalls != 0 {
					t.Fatalf("err=%v repo calls=%d", err, repoCalls)
				}
			case "repository failure":
				if !errors.Is(err, failure) {
					t.Fatal(err)
				}
			case "duplicate":
				var app *apperror.Error
				if !errors.As(err, &app) || app.Kind != "conflict" {
					t.Fatal(err)
				}
			case "cancellation":
				if !errors.Is(err, context.Canceled) || hashCalls != 0 || repoCalls != 0 {
					t.Fatalf("err=%v calls=%d/%d", err, hashCalls, repoCalls)
				}
			}
		})
	}
}
