package iamhttp

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpresponse"
)

type Handler struct {
	register *application.Register
	log      *slog.Logger
	limiter  *limiter
}

func New(register *application.Register, log *slog.Logger) *Handler {
	return &Handler{register: register, log: log, limiter: newLimiter()}
}
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/iam/registrations", h.registerUser)
}
func (h *Handler) registerUser(w http.ResponseWriter, r *http.Request) {
	fail := func(err error) { httpresponse.Error(r.Context(), w, h.log, err) }
	if !h.limiter.allow(r.RemoteAddr, time.Now()) {
		fail(&apperror.Error{Kind: "throttled", Code: "rate_limited", Message: "Too many registration attempts; retry later"})
		return
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		fail(&apperror.Error{Kind: "media_type", Code: "unsupported_media_type", Message: "Content-Type must be application/json"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var max *http.MaxBytesError
		if errors.As(err, &max) {
			fail(&apperror.Error{Kind: "too_large", Code: "body_too_large", Message: "Request body exceeds 4096 bytes"})
		} else {
			fail(&apperror.Error{Kind: "bad_request", Code: "invalid_json", Message: "Could not read request body"})
		}
		return
	}
	input, err := decodeObject(body, "email", "password")
	if err != nil {
		fail(&apperror.Error{Kind: "bad_request", Code: "invalid_json", Message: "Expected one JSON object with string email and password fields"})
		return
	}
	user, err := h.register.Execute(r.Context(), input["email"], input["password"])
	if err != nil {
		fail(err)
		return
	}
	httpresponse.JSON(w, http.StatusCreated, struct {
		ID        string    `json:"id"`
		Email     string    `json:"email"`
		Status    string    `json:"status"`
		CreatedAt time.Time `json:"created_at"`
	}{user.ID, user.Email, user.Status, user.CreatedAt.UTC()})
}

// Token decoding also rejects duplicate keys, null values, unknown fields, and trailing data.
func decodeObject(body []byte, allowed ...string) (map[string]string, error) {
	if !utf8.Valid(body) {
		return nil, errors.New("invalid UTF-8")
	}
	d := json.NewDecoder(bytes.NewReader(body))
	token, err := d.Token()
	if err != nil || token != json.Delim('{') {
		return nil, errors.New("expected object")
	}
	input := make(map[string]string)
	for d.More() {
		token, err = d.Token()
		if err != nil {
			return nil, err
		}
		key, ok := token.(string)
		if !ok || !slices.Contains(allowed, key) {
			return nil, errors.New("unknown field")
		}
		if _, ok := input[key]; ok {
			return nil, errors.New("duplicate field")
		}
		token, err = d.Token()
		if err != nil {
			return nil, err
		}
		value, ok := token.(string)
		if !ok {
			return nil, errors.New("expected string")
		}
		input[key] = value
	}
	if _, err = d.Token(); err != nil {
		return nil, err
	}
	if _, err = d.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("trailing JSON")
	}
	return input, nil
}
