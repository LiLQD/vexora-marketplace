package domain

import (
	"crypto/sha256"
	"encoding/base64"
	"strings"
	"testing"
)

func TestVerificationToken(t *testing.T) {
	seen := map[string]bool{}
	for range 32 {
		token, digest := NewVerificationToken()
		raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
		if err != nil || len(raw) != 32 || len(token) != 43 || seen[token] {
			t.Fatal("token size/entropy/encoding failure")
		}
		seen[token] = true
		got, ok := VerificationDigest(token)
		if !ok || got != digest || digest != sha256.Sum256([]byte(token)) {
			t.Fatal("wrong token digest")
		}
	}
	for _, token := range []string{"", strings.Repeat("a", 42), strings.Repeat("a", 44), strings.Repeat("!", 43), strings.Repeat("A", 42) + "B"} {
		if _, ok := VerificationDigest(token); ok {
			t.Fatalf("accepted noncanonical token %q", token)
		}
	}
}
