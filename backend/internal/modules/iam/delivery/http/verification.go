package iamhttp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpresponse"
)

type VerificationHandler struct {
	request                             *application.RequestVerification
	confirm                             *application.ConfirmVerification
	log                                 *slog.Logger
	requestIPs, emailLimits, confirmIPs *limiter
	slots                               chan struct{}
	responseFloor                       time.Duration
	jitter                              func() time.Duration
}

func NewVerification(request *application.RequestVerification, confirm *application.ConfirmVerification, log *slog.Logger) *VerificationHandler {
	return &VerificationHandler{request: request, confirm: confirm, log: log, requestIPs: newWindowLimiter(10, time.Minute), emailLimits: newWindowLimiter(5, time.Hour), confirmIPs: newWindowLimiter(20, time.Minute), slots: make(chan struct{}, 16), responseFloor: 3 * time.Second, jitter: verificationJitter}
}
func verificationJitter() time.Duration {
	var b [8]byte
	rand.Read(b[:])
	return time.Duration(binary.BigEndian.Uint64(b[:]) % 250000001)
}
func (h *VerificationHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/iam/email-verifications", h.requestVerification)
	mux.HandleFunc("POST /api/v1/iam/email-verifications/confirm", h.confirmVerification)
}
func (h *VerificationHandler) requestVerification(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	if !h.requestIPs.allow(r.RemoteAddr, start) {
		h.throttled(w, r)
		return
	}
	input, err := readVerificationInput(w, r, "email")
	if err != nil {
		httpresponse.Error(r.Context(), w, h.log, err)
		return
	}
	email, valid := domain.NormalizeEmail(input["email"])
	if !valid {
		httpresponse.Error(r.Context(), w, h.log, &apperror.Error{Kind: "validation", Code: "validation_failed", Message: "Invalid verification fields", Fields: map[string]string{"email": "must be a conventional ASCII email address"}})
		return
	}
	emailKey := sha256.Sum256([]byte(email))
	if !h.emailLimits.allowKey(hex.EncodeToString(emailKey[:]), time.Now()) {
		h.throttled(w, r)
		return
	}
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	default:
		httpresponse.Error(r.Context(), w, h.log, &apperror.Error{Kind: "unavailable", Code: "verification_busy", Message: "Verification is busy; retry later"})
		return
	}
	// Choose the floor independently of account existence or delivery outcome.
	floor := time.Now().Add(h.responseFloor + h.jitter())
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	err = h.request.Execute(ctx, email)
	cancel()
	if err != nil {
		// No raw adapter errors: providers may include SMTP secrets or message content.
		h.log.WarnContext(r.Context(), "Email verification request could not complete", "stage", application.VerificationFailureStage(err))
	}
	timer := time.NewTimer(time.Until(floor))
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-r.Context().Done():
		return
	}
	httpresponse.JSON(w, http.StatusAccepted, struct {
		Message string `json:"message"`
	}{"If this account is eligible, a verification email will be sent"})
}
func (h *VerificationHandler) confirmVerification(w http.ResponseWriter, r *http.Request) {
	if !h.confirmIPs.allow(r.RemoteAddr, time.Now()) {
		h.throttled(w, r)
		return
	}
	input, err := readVerificationInput(w, r, "token")
	if err != nil {
		httpresponse.Error(r.Context(), w, h.log, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := h.confirm.Execute(ctx, input["token"]); err != nil {
		httpresponse.Error(r.Context(), w, h.log, err)
		return
	}
	httpresponse.JSON(w, http.StatusOK, struct {
		Message string `json:"message"`
	}{"Email verified"})
}
func (h *VerificationHandler) throttled(w http.ResponseWriter, r *http.Request) {
	httpresponse.Error(r.Context(), w, h.log, &apperror.Error{Kind: "throttled", Code: "rate_limited", Message: "Too many verification attempts; retry later"})
}
func readVerificationInput(w http.ResponseWriter, r *http.Request, field string) (map[string]string, error) {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return nil, &apperror.Error{Kind: "media_type", Code: "unsupported_media_type", Message: "Content-Type must be application/json"}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1024))
	if err != nil {
		var max *http.MaxBytesError
		if errors.As(err, &max) {
			return nil, &apperror.Error{Kind: "too_large", Code: "body_too_large", Message: "Request body exceeds 1024 bytes"}
		}
		return nil, &apperror.Error{Kind: "bad_request", Code: "invalid_json", Message: "Could not read request body"}
	}
	input, err := decodeObject(body, field)
	if err != nil {
		return nil, &apperror.Error{Kind: "bad_request", Code: "invalid_json", Message: "Expected one JSON object with the supported string field"}
	}
	return input, nil
}
