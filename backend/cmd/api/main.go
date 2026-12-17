package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/config"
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
	return httpserver.Run(ctx, cfg.HTTPAddr, cfg.ShutdownTimeout, log)
}
