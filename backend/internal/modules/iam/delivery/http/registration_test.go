package iamhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpserver"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/logger"
)

type userRepo struct{ calls int }

func (f *userRepo) Create(ctx context.Context, email, hash string) (domain.User, error) {
	f.calls++
	return domain.User{ID: "id", Email: email, Status: "pending_verification", CreatedAt: time.Now().UTC()}, nil
}

type testHasher struct{}

func (testHasher) Hash(context.Context, string) (string, error) { return "hashed", nil }
func TestRegistrationHTTPValidation(t *testing.T) {
	for _, tt := range []struct {
		name, body, contentType string
		status                  int
	}{
		{"success", `{"email":" Buyer@EXAMPLE.COM ","password":"a unique long passphrase"}`, "application/json", 201},
		{"syntax", `{`, "application/json", 400},
		{"unknown", `{"role":"admin"}`, "application/json", 400},
		{"duplicate key", `{"email":"one","email":"two"}`, "application/json", 400},
		{"trailing", `{} {}`, "application/json", 400},
		{"null object", `null`, "application/json", 400},
		{"null field", `{"email":null}`, "application/json", 400},
		{"numeric field", `{"password":123}`, "application/json", 400},
		{"missing", `{}`, "application/json", 422},
		{"invalid fields", `{"email":"invalid","password":"short"}`, "application/json", 422},
		{"wrong type", `{}`, "text/plain", 415},
		{"missing type", `{}`, "", 415},
		{"too large", strings.Repeat(" ", 4097), "application/json", 413},
		{"invalid UTF8", string([]byte{'{', 255, '}'}), "application/json", 400},
	} {
		t.Run(tt.name, func(t *testing.T) {
			repo := &userRepo{}
			log := logger.New(io.Discard, slog.LevelInfo)
			h := New(application.NewRegister(repo, testHasher{}), log)
			req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/registrations", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", tt.contentType)
			req.Header.Set("X-Request-ID", "validation-test")
			w := httptest.NewRecorder()
			httpserver.NewHandler(log, h.RegisterRoutes).ServeHTTP(w, req)
			if w.Code != tt.status {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			if tt.status == 201 {
				if repo.calls != 1 || strings.Contains(w.Body.String(), "password") {
					t.Fatalf("calls=%d body=%s", repo.calls, w.Body.String())
				}
			} else {
				if repo.calls != 0 {
					t.Fatal("invalid input persisted")
				}
				var data struct {
					Error struct {
						RequestID string `json:"request_id"`
					}
				}
				if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil || data.Error.RequestID != "validation-test" {
					t.Fatalf("bad error body %s", w.Body.String())
				}
			}
		})
	}
}
func TestLimiter(t *testing.T) {
	l := newLimiter()
	now := time.Now()
	var allowed atomic.Int32
	var wg sync.WaitGroup
	for i := range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if l.allow("127.0.0.1:"+string(rune('a'+i)), now) {
				allowed.Add(1)
			}
		}()
	}
	wg.Wait()
	if allowed.Load() != 5 {
		t.Fatalf("allowed=%d want 5", allowed.Load())
	}
	if !l.allow("127.0.0.1:80", now.Add(time.Minute)) {
		t.Fatal("window did not reset")
	}
	// A full table evicts its oldest window: new keys stay admitted, memory stays bounded.
	l = newLimiter()
	exhaust := func(key string, at time.Time) {
		t.Helper()
		for range 5 {
			if !l.allow(key, at) {
				t.Fatalf("%s rejected within quota", key)
			}
		}
		if l.allow(key, at) {
			t.Fatalf("%s exceeded quota", key)
		}
	}
	exhaust("oldest", now)
	exhaust("renewed", now)
	for i := range maxTrackedKeys - 2 {
		l.allow(fmt.Sprintf("peer-%d", i), now.Add(time.Second))
	}
	later := now.Add(time.Minute)
	exhaust("renewed", later) // A renewed window is no longer among the oldest.
	exhaust("new-peer", later)
	if len(l.clients) != maxTrackedKeys || l.order.Len() != maxTrackedKeys {
		t.Fatalf("tracked=%d/%d want %d", len(l.clients), l.order.Len(), maxTrackedKeys)
	}
	if _, ok := l.clients["oldest"]; ok {
		t.Fatal("oldest window not evicted")
	}
	if l.allow("renewed", later) || l.allow("new-peer", later) {
		t.Fatal("eviction reset a recent quota")
	}
}
