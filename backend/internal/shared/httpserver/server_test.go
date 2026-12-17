package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/correlation"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/logger"
)

func TestHandler(t *testing.T) {
	for _, tt := range []struct {
		name, method, path string
		status             int
	}{
		{"health", http.MethodGet, "/healthz", http.StatusOK},
		{"head", http.MethodHead, "/healthz", http.StatusOK},
		{"unknown route", http.MethodGet, "/missing", http.StatusNotFound},
		{"wrong method", http.MethodPost, "/healthz", http.StatusMethodNotAllowed},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var output bytes.Buffer
			r := httptest.NewRequest(tt.method, tt.path, nil)
			r.Header.Set(correlation.Header, "request-123")
			w := httptest.NewRecorder()
			NewHandler(logger.New(&output, slog.LevelInfo)).ServeHTTP(w, r)
			if w.Code != tt.status || w.Header().Get(correlation.Header) != "request-123" {
				t.Fatalf("status = %d, headers = %v", w.Code, w.Header())
			}
			if tt.name == "health" && (w.Body.String() != "{\"status\":\"ok\"}\n" || w.Header().Get("Content-Type") != "application/json") {
				t.Fatalf("unexpected health response: %s %v", w.Body.String(), w.Header())
			}
			var record struct {
				ID     string `json:"request_id"`
				Status int
				Method string
				Path   string
			}
			if err := json.Unmarshal(output.Bytes(), &record); err != nil {
				t.Fatal(err)
			}
			if record.ID != "request-123" || record.Status != tt.status || record.Method != tt.method || record.Path != tt.path {
				t.Fatalf("unexpected request log: %s", output.String())
			}
		})
	}
}

func TestShutdown(t *testing.T) {
	for _, timeout := range []bool{false, true} {
		name := "drains active request"
		if timeout {
			name = "closes active request after deadline"
		}
		t.Run(name, func(t *testing.T) {
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			started := make(chan struct{})
			release := make(chan struct{}, 1)
			defer close(release)
			h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				close(started)
				select {
				case <-release:
					_, _ = w.Write([]byte("finished"))
				case <-r.Context().Done():
				}
			})
			duration := 5 * time.Second
			if timeout {
				duration = 50 * time.Millisecond
			}
			result := make(chan error, 1)
			go func() { result <- serve(ctx, listener, duration, logger.New(io.Discard, slog.LevelInfo), h) }()
			request := make(chan error, 1)
			client := &http.Client{Timeout: 5 * time.Second}
			defer client.CloseIdleConnections()
			go func() {
				response, err := client.Get("http://" + listener.Addr().String())
				if err == nil {
					defer response.Body.Close()
					var body []byte
					body, err = io.ReadAll(response.Body)
					if err == nil && string(body) != "finished" {
						err = errors.New("incomplete response")
					}
				}
				request <- err
			}()
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("request did not start")
			}
			cancel()
			if !timeout {
				select {
				case err := <-result:
					t.Fatalf("server exited before request drained: %v", err)
				case <-time.After(20 * time.Millisecond):
				}
				release <- struct{}{}
			}
			select {
			case err := <-result:
				if timeout && !errors.Is(err, context.DeadlineExceeded) {
					t.Fatalf("shutdown error = %v, want deadline exceeded", err)
				}
				if !timeout && err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("server did not stop")
			}
			select {
			case err := <-request:
				if (err != nil) != timeout {
					t.Fatalf("request error = %v, want failure %v", err, timeout)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("request did not finish")
			}
		})
	}
}
