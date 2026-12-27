package application

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

type fakeVerificationRepository struct {
	reserve func(context.Context, string, [32]byte) (bool, error)
	finish  func(context.Context, [32]byte, bool) error
	confirm func(context.Context, [32]byte) (bool, error)
}

func (f fakeVerificationRepository) ReserveVerification(ctx context.Context, email string, digest [32]byte) (bool, error) {
	return f.reserve(ctx, email, digest)
}
func (f fakeVerificationRepository) FinishVerificationDelivery(ctx context.Context, digest [32]byte, sent bool) error {
	return f.finish(ctx, digest, sent)
}
func (f fakeVerificationRepository) ConfirmVerification(ctx context.Context, digest [32]byte) (bool, error) {
	return f.confirm(ctx, digest)
}

type fakeEmailSender struct {
	send func(context.Context, string, string) error
}

func (f fakeEmailSender) SendVerification(ctx context.Context, email, token string) error {
	return f.send(ctx, email, token)
}
func TestRequestVerification(t *testing.T) {
	for _, name := range []string{"sent", "ineligible", "cooldown", "database failure", "SMTP failure", "cancel during SMTP", "bookkeeping failure", "SMTP and bookkeeping failure", "invalid email", "cancel before reservation"} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if name == "cancel before reservation" {
				cancel()
			}
			var saved [32]byte
			reserves, sends, finishes := 0, 0, 0
			failure := errors.New("repository failed")
			repository := fakeVerificationRepository{
				reserve: func(got context.Context, email string, digest [32]byte) (bool, error) {
					reserves++
					if got != ctx || email != "buyer@example.com" {
						t.Fatal("context/email not propagated")
					}
					saved = digest
					if name == "database failure" {
						return false, failure
					}
					return name != "ineligible" && name != "cooldown", nil
				},
				finish: func(got context.Context, digest [32]byte, sent bool) error {
					finishes++
					if got.Err() != nil || digest != saved {
						t.Fatal("cleanup cancelled or wrong digest")
					}
					if _, ok := got.Deadline(); !ok {
						t.Fatal("cleanup has no deadline")
					}
					if sent != (name != "SMTP failure" && name != "SMTP and bookkeeping failure" && name != "cancel during SMTP") {
						t.Fatal("incorrect delivery state")
					}
					if name == "bookkeeping failure" || name == "SMTP and bookkeeping failure" {
						return failure
					}
					return nil
				},
			}
			sender := fakeEmailSender{func(got context.Context, email, token string) error {
				sends++
				digest, valid := domain.VerificationDigest(token)
				if got != ctx || email != "buyer@example.com" || !valid || digest != saved {
					t.Fatal("incorrect email payload")
				}
				if name == "cancel during SMTP" {
					cancel()
				}
				if name == "SMTP failure" || name == "SMTP and bookkeeping failure" || name == "cancel during SMTP" {
					return errors.New("echoed secret-token SMTP-password")
				}
				return nil
			}}
			email := " Buyer@EXAMPLE.COM "
			if name == "invalid email" {
				email = "bad"
			}
			err := NewRequestVerification(repository, sender).Execute(ctx, email)
			if err != nil && strings.Contains(err.Error(), "secret-token") {
				t.Fatal("SMTP secret leaked")
			}
			stages := map[string]string{"database failure": "reserve", "SMTP failure": "delivery", "cancel during SMTP": "delivery", "SMTP and bookkeeping failure": "delivery_and_finish", "bookkeeping failure": "finish"}
			if want, ok := stages[name]; ok && VerificationFailureStage(err) != want {
				t.Fatalf("stage=%q want=%q", VerificationFailureStage(err), want)
			}
			switch name {
			case "sent":
				if err != nil || reserves != 1 || sends != 1 || finishes != 1 {
					t.Fatalf("err=%v calls=%d/%d/%d", err, reserves, sends, finishes)
				}
			case "ineligible", "cooldown":
				if err != nil || sends != 0 || finishes != 0 {
					t.Fatalf("unexpected send: %v", err)
				}
			case "invalid email", "cancel before reservation":
				if err == nil || reserves != 0 {
					t.Fatalf("err=%v reserves=%d", err, reserves)
				}
			case "database failure":
				if !errors.Is(err, failure) || sends != 0 {
					t.Fatal(err)
				}
			case "SMTP failure", "SMTP and bookkeeping failure", "cancel during SMTP":
				var app *apperror.Error
				if !errors.As(err, &app) || app.Code != "verification_delivery_failed" || finishes != 1 {
					t.Fatal(err)
				}
			case "bookkeeping failure":
				if !errors.Is(err, failure) {
					t.Fatal(err)
				}
			}
		})
	}
}
func TestConfirmVerification(t *testing.T) {
	for _, name := range []string{"valid", "expired or consumed", "malformed", "database failure"} {
		t.Run(name, func(t *testing.T) {
			token, digest := domain.NewVerificationToken()
			calls := 0
			failure := errors.New("database failed")
			repo := fakeVerificationRepository{confirm: func(ctx context.Context, got [32]byte) (bool, error) {
				calls++
				if got != digest {
					t.Fatal("wrong digest")
				}
				if name == "database failure" {
					return false, failure
				}
				return name == "valid", nil
			}}
			if name == "malformed" {
				token = "invalid"
			}
			err := NewConfirmVerification(repo).Execute(context.Background(), token)
			if name == "valid" {
				if err != nil {
					t.Fatal(err)
				}
			} else if name == "database failure" {
				if !errors.Is(err, failure) {
					t.Fatal(err)
				}
			} else {
				var app *apperror.Error
				if !errors.As(err, &app) || app.Code != "invalid_verification_token" {
					t.Fatal(err)
				}
			}
			if name == "malformed" && calls != 0 {
				t.Fatal("malformed token queried storage")
			}
		})
	}
}
