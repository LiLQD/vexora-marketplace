package correlation

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestMiddleware(t *testing.T) {
	uuid := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	for _, input := range []string{"trace-123_test.1", "", strings.Repeat("a", 129), "contains spaces", "bad\nvalue", "日本語"} {
		t.Run(input, func(t *testing.T) {
			var contextID string
			h := Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				contextID = ID(r.Context())
			}))
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.Header.Set(Header, input)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			got := w.Header().Get(Header)
			if got == "" || got != contextID {
				t.Fatalf("response ID %q differs from context ID %q", got, contextID)
			}
			if input == "trace-123_test.1" {
				if got != input {
					t.Errorf("ID = %q, want %q", got, input)
				}
			} else if !uuid.MatchString(got) {
				t.Errorf("generated ID is not UUID v4: %q", got)
			}
		})
	}
	if got := ID(context.Background()); got != "" {
		t.Errorf("ID on empty context = %q", got)
	}
}
