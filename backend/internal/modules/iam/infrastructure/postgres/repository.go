package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres/sqlc"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct {
	queries *sqlc.Queries
	pool    *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Repository { return &Repository{queries: sqlc.New(pool), pool: pool} }
func (r *Repository) Create(ctx context.Context, email, passwordHash string) (domain.User, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	row, err := r.queries.CreateUser(ctx, sqlc.CreateUserParams{Email: email, PasswordHash: passwordHash})
	if err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" && pg.ConstraintName == "iam_users_email_key" {
			return domain.User{}, &apperror.Error{Kind: "conflict", Code: "email_exists", Message: "An account with this email already exists", Cause: err}
		}
		if unavailable(err) {
			return domain.User{}, &apperror.Error{Kind: "unavailable", Code: "database_unavailable", Message: "Registration is temporarily unavailable", Cause: err}
		}
		return domain.User{}, fmt.Errorf("insert IAM user: %w", err)
	}
	return domain.User{ID: row.ID.String(), Email: row.Email, Status: row.Status, CreatedAt: row.CreatedAt.Time.UTC()}, nil
}
