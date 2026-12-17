package httpresponse

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/correlation"
)

func JSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func Error(ctx context.Context, w http.ResponseWriter, log *slog.Logger, err error) {
	status, code, message := http.StatusInternalServerError, "internal_error", "An internal error occurred"
	var fields map[string]string
	var app *apperror.Error
	if errors.As(err, &app) {
		statuses := map[string]int{"bad_request": 400, "validation": 422, "conflict": 409, "too_large": 413, "media_type": 415, "throttled": 429, "unavailable": 503}
		if s, ok := statuses[app.Kind]; ok {
			status, code, message, fields = s, app.Code, app.Message, app.Fields
		}
	} else if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		status, code, message = 503, "request_unavailable", "Request could not complete; retry later"
	}
	if status >= 500 {
		log.ErrorContext(ctx, "Request failed", "error", err)
	}
	if status == 429 || status == 503 {
		w.Header().Set("Retry-After", "60")
	}
	JSON(w, status, errorEnvelope{Error: errorDetail{Code: code, Message: message, Fields: fields, RequestID: correlation.ID(ctx)}})
}

type errorEnvelope struct {
	Error errorDetail `json:"error"`
}
type errorDetail struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	Fields    map[string]string `json:"fields,omitempty"`
	RequestID string            `json:"request_id"`
}
