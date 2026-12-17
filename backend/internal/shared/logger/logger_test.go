package logger

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/correlation"
)

func TestContextLogging(t *testing.T) {
	var output bytes.Buffer
	log := New(&output, slog.LevelInfo).With("service", "api").WithGroup("request")
	h := correlation.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.DebugContext(r.Context(), "hidden")
		log.InfoContext(r.Context(), "received")
	}))
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.Header.Set(correlation.Header, "test-id")
	h.ServeHTTP(httptest.NewRecorder(), r)
	var record struct {
		Time    string
		Message string `json:"msg"`
		Service string
		Request struct {
			ID string `json:"request_id"`
		}
	}
	if err := json.Unmarshal(output.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	if record.Message != "received" || record.Service != "api" || record.Request.ID != "test-id" || !strings.HasSuffix(record.Time, "Z") {
		t.Fatalf("unexpected log: %s", output.String())
	}
}

func TestBackgroundLogging(t *testing.T) {
	var output bytes.Buffer
	New(&output, slog.LevelInfo).InfoContext(context.Background(), "startup")
	var record map[string]any
	if err := json.Unmarshal(output.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	if _, ok := record["request_id"]; ok {
		t.Fatalf("background log has request ID: %s", output.String())
	}
}
