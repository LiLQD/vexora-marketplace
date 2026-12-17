package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	if len(os.Args) != 2 || (os.Args[1] != "up" && os.Args[1] != "down" && os.Args[1] != "status") {
		return fmt.Errorf("usage: migrate up|down|status (down destroys data; development/test only)")
	}
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		return fmt.Errorf("DATABASE_URL is required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	p, closeDB, err := postgres.Migrations(ctx, url)
	if err != nil {
		return fmt.Errorf("initialize migrations: %w", err)
	}
	defer closeDB()
	switch os.Args[1] {
	case "up":
		_, err = p.Up(ctx)
	case "down":
		_, err = p.Down(ctx)
	case "status":
		statuses, statusErr := p.Status(ctx)
		err = statusErr
		for _, s := range statuses {
			fmt.Printf("%v %s\n", s.State, s.Source.Path)
		}
	}
	if err != nil {
		return fmt.Errorf("migrate %s: %w", os.Args[1], err)
	}
	return nil
}
