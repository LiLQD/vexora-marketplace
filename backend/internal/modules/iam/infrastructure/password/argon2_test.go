package password

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/apperror"
	"golang.org/x/crypto/argon2"
)

func TestHash(t *testing.T) {
	h := New()
	secret := "  a unique long passphrase  "
	hashes := make([]string, 2)
	var wg sync.WaitGroup
	for i := range hashes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var err error
			hashes[i], err = h.Hash(context.Background(), secret)
			if err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if hashes[0] == hashes[1] {
		t.Fatal("salts reused")
	}
	for _, encoded := range hashes {
		parts := strings.Split(encoded, "$")
		if len(parts) != 6 || parts[1] != "argon2id" || parts[2] != "v=19" || parts[3] != "m=19456,t=2,p=1" {
			t.Fatalf("bad encoding: %q", encoded)
		}
		salt, err := base64.RawStdEncoding.DecodeString(parts[4])
		if err != nil || len(salt) != 16 {
			t.Fatal("bad salt")
		}
		got, err := base64.RawStdEncoding.DecodeString(parts[5])
		if err != nil || len(got) != 32 {
			t.Fatal("bad hash")
		}
		if !bytes.Equal(got, argon2.IDKey([]byte(secret), salt, 2, 19456, 1, 32)) {
			t.Fatal("password bytes did not verify")
		}
		if bytes.Equal(got, argon2.IDKey([]byte(strings.TrimSpace(secret)), salt, 2, 19456, 1, 32)) {
			t.Fatal("password trimmed")
		}
	}
}
func TestHashFailures(t *testing.T) {
	for _, name := range []string{"blocklist", "busy", "cancelled"} {
		t.Run(name, func(t *testing.T) {
			h := New()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			password := "a unique long passphrase"
			if name == "blocklist" {
				password = "PasswordPassword"
			}
			if name == "busy" {
				h.permits <- struct{}{}
				h.permits <- struct{}{}
			}
			if name == "cancelled" {
				cancel()
			}
			hash, err := h.Hash(ctx, password)
			if hash != "" || err == nil {
				t.Fatalf("hash=%q error=%v", hash, err)
			}
			if name == "cancelled" {
				if !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
				return
			}
			var app *apperror.Error
			if !errors.As(err, &app) {
				t.Fatal(err)
			}
			want := "validation"
			if name == "busy" {
				want = "unavailable"
			}
			if app.Kind != want {
				t.Fatalf("kind=%s want=%s", app.Kind, want)
			}
		})
	}
}
