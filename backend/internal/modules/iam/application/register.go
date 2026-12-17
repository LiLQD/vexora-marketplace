package application

import (
	"context"
	"fmt"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

type Register struct {
	users     domain.UserRepository
	passwords domain.PasswordHasher
}

func NewRegister(users domain.UserRepository, passwords domain.PasswordHasher) *Register {
	return &Register{users: users, passwords: passwords}
}
func (uc *Register) Execute(ctx context.Context, email, password string) (domain.User, error) {
	if err := ctx.Err(); err != nil {
		return domain.User{}, fmt.Errorf("register: %w", err)
	}
	email, fields := domain.ValidateRegistration(email, password)
	if len(fields) != 0 {
		return domain.User{}, &apperror.Error{Kind: "validation", Code: "validation_failed", Message: "Invalid registration fields", Fields: fields}
	}
	hash, err := uc.passwords.Hash(ctx, password)
	if err != nil {
		return domain.User{}, fmt.Errorf("hash registration password: %w", err)
	}
	user, err := uc.users.Create(ctx, email, hash)
	if err != nil {
		return domain.User{}, fmt.Errorf("create registered user: %w", err)
	}
	return user, nil
}
