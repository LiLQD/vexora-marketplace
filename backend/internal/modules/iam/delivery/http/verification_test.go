package iamhttp

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpserver"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/logger"
)

type verificationRepo struct {
	eligible bool
	confirm  bool
	failure  bool
	reserves int
}

func (f *verificationRepo) ReserveVerification(context.Context, string, [32]byte) (bool, error) {
	f.reserves++
	if f.failure {
		return false, errors.New("sensitive storage failure")
	}
	return f.eligible, nil
}
func (f *verificationRepo) FinishVerificationDelivery(context.Context, [32]byte, bool) error {
	return nil
}
func (f *verificationRepo) ConfirmVerification(context.Context, [32]byte) (bool, error) {
	return f.confirm, nil
}

type failingSender struct{ fail bool }

func (f failingSender) SendVerification(context.Context, string, string) error {
	if f.fail {
		return errors.New("secret token SMTP credentials")
	}
	return nil
}
func TestGenericVerificationResponses(t *testing.T) {
	var expected string
	for _, name := range []string{"pending", "unknown", "active", "cooldown", "SMTP failure", "database failure"} {
		t.Run(name, func(t *testing.T) {
			var output bytes.Buffer
			log := logger.New(&output, slog.LevelInfo)
			repo := &verificationRepo{eligible: name == "pending" || name == "SMTP failure", failure: name == "database failure"}
			h := NewVerification(application.NewRequestVerification(repo, failingSender{fail: name == "SMTP failure"}), application.NewConfirmVerification(repo), log)
			h.responseFloor = 10 * time.Millisecond
			h.jitter = func() time.Duration { return 0 }
			req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications", strings.NewReader(`{"email":" Buyer@example.com "}`))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Request-ID", "verification-request")
			w := httptest.NewRecorder()
			start := time.Now()
			httpserver.NewHandler(log, h.RegisterRoutes).ServeHTTP(w, req)
			if time.Since(start) < h.responseFloor || w.Code != 202 {
				t.Fatalf("response not padded/generic: %d %s", w.Code, w.Body.String())
			}
			stage := map[string]string{"SMTP failure": "delivery", "database failure": "reserve"}[name]
			if stage != "" && !strings.Contains(output.String(), `"stage":"`+stage+`"`) {
				t.Fatalf("missing failure stage %q: %s", stage, output.String())
			}
			if expected == "" {
				expected = w.Body.String()
			}
			if w.Body.String() != expected || strings.Contains(output.String(), "secret") || strings.Contains(output.String(), "sensitive") {
				t.Fatal("generic response or log redaction failure")
			}
		})
	}
}
func TestVerificationValidationAndLimits(t *testing.T) {
	for _, tt := range []struct {
		name, path, body, media string
		status                  int
	}{
		{"unknown field", "", `{"email":"buyer@example.com","role":"admin"}`, "application/json", 400},
		{"duplicate field", "", `{"email":"a","email":"b"}`, "application/json", 400},
		{"invalid email", "", `{"email":"bad"}`, "application/json", 422},
		{"wrong media", "", `{}`, "text/plain", 415},
		{"large body", "", strings.Repeat(" ", 1025), "application/json", 413},
		{"invalid token", "/confirm", `{"token":"invalid"}`, "application/json", 422},
		{"missing token", "/confirm", `{}`, "application/json", 422},
	} {
		t.Run(tt.name, func(t *testing.T) {
			repo := &verificationRepo{}
			log := logger.New(&bytes.Buffer{}, slog.LevelInfo)
			h := NewVerification(application.NewRequestVerification(repo, failingSender{}), application.NewConfirmVerification(repo), log)
			req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications"+tt.path, strings.NewReader(tt.body))
			req.Header.Set("Content-Type", tt.media)
			w := httptest.NewRecorder()
			httpserver.NewHandler(log, h.RegisterRoutes).ServeHTTP(w, req)
			if w.Code != tt.status {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
	log := logger.New(&bytes.Buffer{}, slog.LevelInfo)
	repo := &verificationRepo{}
	h := NewVerification(application.NewRequestVerification(repo, failingSender{}), application.NewConfirmVerification(repo), log)
	h.responseFloor = 0
	h.jitter = func() time.Duration { return 0 }
	handler := httpserver.NewHandler(log, h.RegisterRoutes)
	// Per-email limits apply even when the client changes IP and email casing.
	for i := range 6 {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications", strings.NewReader(`{"email":" Buyer@EXAMPLE.com "}`))
		req.RemoteAddr = string(rune('a'+i)) + ":1234"
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		want := 202
		if i == 5 {
			want = 429
		}
		if w.Code != want {
			t.Fatalf("email limit: status=%d want=%d", w.Code, want)
		}
	}
	// Global bounded in-flight capacity rejects before account lookup.
	for range cap(h.slots) {
		h.slots <- struct{}{}
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications", strings.NewReader(`{"email":"different@example.com"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != 503 {
		t.Fatalf("capacity status=%d", w.Code)
	}
}

type waitingSender struct{}

func (waitingSender) SendVerification(ctx context.Context, email, token string) error {
	<-ctx.Done()
	return ctx.Err()
}
func TestVerificationBoundsSlowSMTPAndCancellation(t *testing.T) {
	repo := &verificationRepo{eligible: true}
	log := logger.New(&bytes.Buffer{}, slog.LevelInfo)
	h := NewVerification(application.NewRequestVerification(repo, waitingSender{}), application.NewConfirmVerification(repo), log)
	h.jitter = func() time.Duration { return 0 }
	req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications", strings.NewReader(`{"email":"buyer@example.com"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	start := time.Now()
	httpserver.NewHandler(log, h.RegisterRoutes).ServeHTTP(w, req)
	if w.Code != 202 || time.Since(start) < h.responseFloor {
		t.Fatalf("slow SMTP escaped generic floor: %d", w.Code)
	}
	// A disconnected request does not spend the remaining padding budget.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications", strings.NewReader(`{"email":"other@example.com"}`)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	done := make(chan struct{})
	go func() {
		defer close(done)
		httpserver.NewHandler(log, h.RegisterRoutes).ServeHTTP(httptest.NewRecorder(), req)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("cancelled request remained in padding")
	}
}

type delayedBody struct {
	io.Reader
	delay time.Duration
}

func (b *delayedBody) Read(p []byte) (int, error) {
	if b.delay > 0 {
		time.Sleep(b.delay)
		b.delay = 0
	}
	return b.Reader.Read(p)
}
func TestPaddingStartsAfterBodyValidation(t *testing.T) {
	repo := &verificationRepo{}
	log := logger.New(&bytes.Buffer{}, slog.LevelInfo)
	h := NewVerification(application.NewRequestVerification(repo, failingSender{}), application.NewConfirmVerification(repo), log)
	h.responseFloor = 20 * time.Millisecond
	h.jitter = func() time.Duration { return 0 }
	delay := 30 * time.Millisecond
	req := httptest.NewRequest(http.MethodPost, "/api/v1/iam/email-verifications", &delayedBody{Reader: strings.NewReader(`{"email":"buyer@example.com"}`), delay: delay})
	req.Header.Set("Content-Type", "application/json")
	start := time.Now()
	httpserver.NewHandler(log, h.RegisterRoutes).ServeHTTP(httptest.NewRecorder(), req)
	if time.Since(start) < delay+h.responseFloor {
		t.Fatal("slow request body bypassed response padding")
	}
}
