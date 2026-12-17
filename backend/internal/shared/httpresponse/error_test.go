package httpresponse

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
)

func TestErrors(t *testing.T) {
	for _, tt := range []struct {
		name   string
		err    error
		status int
	}{
		{"validation", &apperror.Error{Kind: "validation", Code: "validation_failed", Message: "Invalid fields", Fields: map[string]string{"email": "invalid"}}, 422},
		{"conflict", &apperror.Error{Kind: "conflict", Code: "email_exists", Message: "Exists"}, 409},
		{"unavailable", &apperror.Error{Kind: "unavailable", Code: "database_unavailable", Message: "Unavailable", Cause: errors.New("secret internals")}, 503},
		{"deadline", context.DeadlineExceeded, 503},
		{"unknown", errors.New("secret internals"), 500},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			Error(context.Background(), w, slog.New(slog.NewJSONHandler(io.Discard, nil)), tt.err)
			if w.Code != tt.status || strings.Contains(w.Body.String(), "secret internals") {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
}
