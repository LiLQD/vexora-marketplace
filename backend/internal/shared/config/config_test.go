package config

import (
	"log/slog"
	"testing"
	"time"
)

func TestLoad(t *testing.T) {
	tests := []struct {
		name string
		env  map[string]string
		want Config
		fail bool
	}{
		{name: "defaults", want: Config{"127.0.0.1:8080", slog.LevelInfo, 10 * time.Second, "postgres://localhost/vexora", 10}},
		{name: "overrides", env: map[string]string{"HTTP_ADDR": "[::1]:9000", "LOG_LEVEL": "debug", "SHUTDOWN_TIMEOUT": "2s"}, want: Config{"[::1]:9000", slog.LevelDebug, 2 * time.Second, "postgres://localhost/vexora", 10}},
		{name: "missing port", env: map[string]string{"HTTP_ADDR": "localhost"}, fail: true},
		{name: "empty address", env: map[string]string{"HTTP_ADDR": ""}, fail: true},
		{name: "non numeric port", env: map[string]string{"HTTP_ADDR": ":http"}, fail: true},
		{name: "zero port", env: map[string]string{"HTTP_ADDR": ":0"}, fail: true},
		{name: "large port", env: map[string]string{"HTTP_ADDR": ":65536"}, fail: true},
		{name: "bad log level", env: map[string]string{"LOG_LEVEL": "verbose"}, fail: true},
		{name: "bad duration", env: map[string]string{"SHUTDOWN_TIMEOUT": "ten"}, fail: true},
		{name: "zero timeout", env: map[string]string{"SHUTDOWN_TIMEOUT": "0s"}, fail: true},
		{name: "missing database", env: map[string]string{"DATABASE_URL": ""}, fail: true},
		{name: "invalid database scheme", env: map[string]string{"DATABASE_URL": "https://localhost/db"}, fail: true},
		{name: "invalid database pool", env: map[string]string{"DATABASE_MAX_CONNS": "0"}, fail: true},
		{name: "negative timeout", env: map[string]string{"SHUTDOWN_TIMEOUT": "-1s"}, fail: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := load(func(key string) (string, bool) {
				v, ok := tt.env[key]
				if key == "DATABASE_URL" && !ok {
					return "postgres://localhost/vexora", true
				}
				return v, ok
			})
			if (err != nil) != tt.fail {
				t.Fatalf("Load() error = %v, want failure %v", err, tt.fail)
			}
			if !tt.fail && got != tt.want {
				t.Errorf("Load() = %+v, want %+v", got, tt.want)
			}
		})
	}
}
