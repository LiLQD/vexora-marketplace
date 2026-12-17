package domain

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"strings"
)

// VerificationRepository operations encapsulate atomic issuance and activation.
type VerificationRepository interface {
	ReserveVerification(ctx context.Context, email string, digest [32]byte) (bool, error)
	FinishVerificationDelivery(ctx context.Context, digest [32]byte, sent bool) error
	ConfirmVerification(ctx context.Context, digest [32]byte) (bool, error)
}

type EmailSender interface {
	SendVerification(ctx context.Context, email, token string) error
}

func NormalizeEmail(email string) (string, bool) {
	email = strings.ToLower(strings.TrimSpace(email))
	return email, validEmail(email)
}
func NewVerificationToken() (string, [32]byte) {
	var secret [32]byte
	rand.Read(secret[:])
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	return token, sha256.Sum256([]byte(token))
}
func VerificationDigest(token string) ([32]byte, bool) {
	if len(token) != 43 {
		return [32]byte{}, false
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(decoded) != 32 {
		return [32]byte{}, false
	}
	return sha256.Sum256([]byte(token)), true
}
