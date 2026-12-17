package password

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"fmt"
	"strings"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"golang.org/x/crypto/argon2"
)

//go:embed common-passwords.txt
var commonPasswords string

// Hasher bounds expensive Argon2 work per process. The embedded blocklist is immutable.
type Hasher struct {
	permits chan struct{}
	blocked map[string]struct{}
}

func New() *Hasher {
	blocked := make(map[string]struct{})
	for _, line := range strings.Split(commonPasswords, "\n") {
		if line != "" && !strings.HasPrefix(line, "#") {
			blocked[line] = struct{}{}
		}
	}
	return &Hasher{permits: make(chan struct{}, 2), blocked: blocked}
}
func (h *Hasher) Hash(ctx context.Context, password string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("hash password: %w", err)
	}
	if _, ok := h.blocked[strings.ToLower(password)]; ok {
		return "", &apperror.Error{Kind: "validation", Code: "validation_failed", Message: "Invalid registration fields", Fields: map[string]string{"password": "choose a less common password"}}
	}
	select {
	case h.permits <- struct{}{}:
		defer func() { <-h.permits }()
	default:
		return "", &apperror.Error{Kind: "unavailable", Code: "registration_busy", Message: "Registration is busy; retry later"}
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate password salt: %w", err)
	}
	hash := argon2.IDKey([]byte(password), salt, 2, 19456, 1, 32)
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("hash password: %w", err)
	}
	return fmt.Sprintf("$argon2id$v=19$m=19456,t=2,p=1$%s$%s", base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(hash)), nil
}
