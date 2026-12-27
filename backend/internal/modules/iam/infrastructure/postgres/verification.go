package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres/sqlc"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"github.com/jackc/pgx/v5"
)

func (r *Repository) ReserveVerification(ctx context.Context, email string, digest [32]byte) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin verification reservation: %w", err)
	}
	defer tx.Rollback(ctx)
	q := r.queries.WithTx(tx)
	user, err := q.LockVerificationUserByEmail(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("lock verification account: %w", err)
	}
	if user.Status != "pending_verification" {
		return false, nil
	}
	_, err = q.ReserveVerification(ctx, sqlc.ReserveVerificationParams{UserID: user.ID, TokenHash: digest[:]})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("reserve verification token: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("commit verification reservation: %w", err)
	}
	return true, nil
}
func (r *Repository) FinishVerificationDelivery(ctx context.Context, digest [32]byte, sent bool) error {
	state := "failed"
	if sent {
		state = "sent"
	}
	if err := r.queries.FinishVerificationDelivery(ctx, sqlc.FinishVerificationDeliveryParams{DeliveryState: state, TokenHash: digest[:]}); err != nil {
		return fmt.Errorf("record verification delivery: %w", err)
	}
	return nil
}
func (r *Repository) ConfirmVerification(ctx context.Context, digest [32]byte) (bool, error) {
	confirmed, err := r.confirmVerification(ctx, digest)
	if err != nil && unavailable(err) {
		return false, &apperror.Error{Kind: "unavailable", Code: "database_unavailable", Message: "Verification is temporarily unavailable", Cause: err}
	}
	return confirmed, err
}
func (r *Repository) confirmVerification(ctx context.Context, digest [32]byte) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin verification confirmation: %w", err)
	}
	defer tx.Rollback(ctx)
	q := r.queries.WithTx(tx)
	owner, err := q.VerificationOwner(ctx, digest[:])
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("find verification owner: %w", err)
	}
	user, err := q.LockVerificationUserByID(ctx, owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("lock verification owner: %w", err)
	}
	if user.Status != "pending_verification" {
		return false, nil
	}
	_, err = q.ConsumeVerification(ctx, digest[:])
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("consume verification token: %w", err)
	}
	rows, err := q.ActivateVerifiedUser(ctx, owner)
	if err != nil {
		return false, fmt.Errorf("activate verified account: %w", err)
	}
	if rows != 1 {
		return false, fmt.Errorf("verification account changed unexpectedly")
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("commit verification activation: %w", err)
	}
	return true, nil
}
