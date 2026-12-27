package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

// verificationError records which stage failed so callers can log a fixed,
// safe category instead of the underlying error.
type verificationError struct {
	stage string
	err   error
}

func (e *verificationError) Error() string { return e.err.Error() }
func (e *verificationError) Unwrap() error { return e.err }

// VerificationFailureStage returns a fixed category that is safe to log.
func VerificationFailureStage(err error) string {
	var failure *verificationError
	if errors.As(err, &failure) {
		return failure.stage
	}
	return "other"
}

type RequestVerification struct {
	repository domain.VerificationRepository
	sender     domain.EmailSender
}

func NewRequestVerification(repository domain.VerificationRepository, sender domain.EmailSender) *RequestVerification {
	return &RequestVerification{repository: repository, sender: sender}
}
func (uc *RequestVerification) Execute(ctx context.Context, email string) error {
	email, valid := domain.NormalizeEmail(email)
	if !valid {
		return &apperror.Error{Kind: "validation", Code: "validation_failed", Message: "Invalid verification fields", Fields: map[string]string{"email": "must be a conventional ASCII email address"}}
	}
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("request verification: %w", err)
	}
	token, digest := domain.NewVerificationToken()
	reserved, err := uc.repository.ReserveVerification(ctx, email, digest)
	if err != nil {
		return &verificationError{"reserve", fmt.Errorf("reserve email verification: %w", err)}
	}
	if !reserved {
		return nil
	}
	deliveryErr := uc.sender.SendVerification(ctx, email, token)
	// Cleanup/bookkeeping must survive a cancelled request, retaining correlation context.
	finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 500*time.Millisecond)
	defer cancel()
	finishErr := uc.repository.FinishVerificationDelivery(finishCtx, digest, deliveryErr == nil)
	// Do not return arbitrary provider errors: they may contain credentials or raw tokens.
	if deliveryErr != nil {
		stage := "delivery"
		if finishErr != nil {
			stage = "delivery_and_finish"
		}
		return &verificationError{stage, &apperror.Error{Kind: "unavailable", Code: "verification_delivery_failed", Message: "Verification delivery failed"}}
	}
	if finishErr != nil {
		return &verificationError{"finish", fmt.Errorf("finish verification delivery: %w", finishErr)}
	}
	return nil
}

type ConfirmVerification struct{ repository domain.VerificationRepository }

func NewConfirmVerification(repository domain.VerificationRepository) *ConfirmVerification {
	return &ConfirmVerification{repository: repository}
}
func (uc *ConfirmVerification) Execute(ctx context.Context, token string) error {
	digest, valid := domain.VerificationDigest(token)
	if !valid {
		return invalidVerification()
	}
	confirmed, err := uc.repository.ConfirmVerification(ctx, digest)
	if err != nil {
		return fmt.Errorf("confirm email verification: %w", err)
	}
	if !confirmed {
		return invalidVerification()
	}
	return nil
}
func invalidVerification() error {
	return &apperror.Error{Kind: "validation", Code: "invalid_verification_token", Message: "Verification token is invalid or expired"}
}
