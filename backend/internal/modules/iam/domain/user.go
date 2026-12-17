package domain

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"
)

type User struct {
	ID        string
	Email     string
	Status    string
	CreatedAt time.Time
}

type UserRepository interface {
	Create(ctx context.Context, email, passwordHash string) (User, error)
}

type PasswordHasher interface {
	Hash(ctx context.Context, password string) (string, error)
}

// ValidateRegistration defines the supported email identity and password policy.
// Password bytes are never trimmed or normalized.
func ValidateRegistration(email, password string) (string, map[string]string) {
	email = strings.ToLower(strings.TrimSpace(email))
	fields := make(map[string]string)
	if !validEmail(email) {
		fields["email"] = "must be a conventional ASCII email address of at most 254 bytes"
	}
	if !utf8.ValidString(password) || utf8.RuneCountInString(password) < 15 || utf8.RuneCountInString(password) > 128 {
		fields["password"] = "must contain between 15 and 128 Unicode characters"
	}
	return email, fields
}

func validEmail(email string) bool {
	if len(email) > 254 {
		return false
	}
	parts := strings.Split(email, "@")
	if len(parts) != 2 || len(parts[0]) < 1 || len(parts[0]) > 64 {
		return false
	}
	local, host := parts[0], parts[1]
	if strings.HasPrefix(local, ".") || strings.HasSuffix(local, ".") || strings.Contains(local, "..") {
		return false
	}
	for _, c := range local {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.ContainsRune(".!#$%&'*+-/=?^_`{|}~", c)) {
			return false
		}
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	return true
}
