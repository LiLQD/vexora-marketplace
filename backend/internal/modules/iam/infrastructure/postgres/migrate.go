package postgres

import (
	"context"
	"embed"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Migrations uses the same embedded SQL in the CLI and isolated database tests.
func Migrations(ctx context.Context, url string) (*goose.Provider, func(), error) {
	cfg, err := pgx.ParseConfig(url)
	if err != nil {
		return nil, nil, fmt.Errorf("invalid DATABASE_URL")
	}
	db := stdlib.OpenDB(*cfg)
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, nil, fmt.Errorf("connect migration database: %w", err)
	}
	// Bootstrap only the namespace: goose needs it before creating its history table.
	if _, err := db.ExecContext(ctx, "CREATE SCHEMA IF NOT EXISTS iam"); err != nil {
		db.Close()
		return nil, nil, fmt.Errorf("bootstrap IAM namespace: %w", err)
	}
	files, err := fs.Sub(migrationFiles, "migrations")
	if err != nil {
		db.Close()
		return nil, nil, fmt.Errorf("load IAM migrations: %w", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, files, goose.WithTableName("iam.goose_db_version"))
	if err != nil {
		db.Close()
		return nil, nil, fmt.Errorf("initialize IAM migrations: %w", err)
	}
	return provider, func() { _ = db.Close() }, nil
}
