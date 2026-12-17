package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	iamhttp "github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/delivery/http"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/email"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/password"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/config"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/database"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpserver"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/logger"
)

func main() {
	if err := run(); err != nil {
		logger.New(os.Stderr, slog.LevelInfo).ErrorContext(context.Background(), "API failed", "error", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	log := logger.New(os.Stdout, cfg.LogLevel)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := database.Open(ctx, cfg.DatabaseURL, cfg.DatabaseMaxConns)
	if err != nil {
		return err
	}
	defer pool.Close()
	// Require the registration migration before opening the HTTP listener.
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, err := pool.Exec(checkCtx, "SELECT id, email, password_hash, status, created_at FROM iam.users LIMIT 0"); err != nil {
		return fmt.Errorf("IAM schema unavailable; run make migrate-up: %w", err)
	}
	if _, err := pool.Exec(checkCtx, "SELECT token_hash, expires_at, consumed_at, delivery_state FROM iam.email_verifications LIMIT 0"); err != nil {
		return fmt.Errorf("IAM verification schema unavailable; run make migrate-up: %w", err)
	}
	sender, err := email.NewSMTP(email.ConfigFromEnv())
	if err != nil {
		return err
	}
	repository := postgres.New(pool)
	registration := application.NewRegister(repository, password.New())
	handler := iamhttp.New(registration, log)
	verification := iamhttp.NewVerification(application.NewRequestVerification(repository, sender), application.NewConfirmVerification(repository), log)
	return httpserver.Run(ctx, cfg.HTTPAddr, cfg.ShutdownTimeout, log, httpserver.NewHandler(log, handler.RegisterRoutes, verification.RegisterRoutes))
}
