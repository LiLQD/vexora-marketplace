package application

import (
	"context"
	"fmt"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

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
		return fmt.Errorf("reserve email verification: %w", err)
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
		return &apperror.Error{Kind: "unavailable", Code: "verification_delivery_failed", Message: "Verification delivery failed"}
	}
	if finishErr != nil {
		return fmt.Errorf("finish verification delivery: %w", finishErr)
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
