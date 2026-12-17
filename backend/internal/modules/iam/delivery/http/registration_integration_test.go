//go:build integration

package iamhttp_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	iamhttp "github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/delivery/http"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/password"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres/testdb"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpserver"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/logger"
	"golang.org/x/crypto/argon2"
)

func TestRegistrationPostgresHTTP(t *testing.T) {
	pool, _ := testdb.Start(t)
	log := logger.New(io.Discard, slog.LevelInfo)
	newServer := func() *httptest.Server {
		h := iamhttp.New(application.NewRegister(postgres.New(pool), password.New()), log)
		return httptest.NewServer(httpserver.NewHandler(log, h.RegisterRoutes))
	}
	server := newServer()
	defer server.Close()
	request := func(base, email, secret string) (int, string) {
		t.Helper()
		b, _ := json.Marshal(map[string]string{"email": email, "password": secret})
		req, _ := http.NewRequest(http.MethodPost, base+"/api/v1/iam/registrations", strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Request-ID", "integration-request")
		response, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Error(err)
			return 0, ""
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		if response.Header.Get("X-Request-ID") != "integration-request" {
			t.Error("missing correlation ID")
		}
		return response.StatusCode, string(body)
	}
	secret := "  a unique long passphrase  "
	status, body := request(server.URL, " Buyer@EXAMPLE.COM ", secret)
	if status != 201 || strings.Contains(body, "password") || strings.Contains(body, "argon2") {
		t.Fatalf("status=%d body=%s", status, body)
	}
	// Decode explicitly to assert only the documented public fields exist.
	var public map[string]string
	if err := json.Unmarshal([]byte(body), &public); err != nil {
		t.Fatal(err)
	}
	if len(public) != 4 || public["email"] != "buyer@example.com" || public["status"] != "pending_verification" || !strings.HasSuffix(public["created_at"], "Z") {
		t.Fatalf("public result=%v", public)
	}
	userID := public["id"]
	var encoded string
	var verified *string
	if err := pool.QueryRow(context.Background(), "SELECT password_hash, email_verified_at::text FROM iam.users WHERE id=$1", userID).Scan(&encoded, &verified); err != nil {
		t.Fatal(err)
	}
	if verified != nil || encoded == secret {
		t.Fatal("password/verification persisted incorrectly")
	}
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 {
		t.Fatalf("invalid hash format %q", encoded)
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		t.Fatal(err)
	}
	if base64.RawStdEncoding.EncodeToString(argon2.IDKey([]byte(secret), salt, 2, 19456, 1, 32)) != parts[5] {
		t.Fatal("persisted password does not verify")
	}
	if status, body := request(server.URL, "buyer@example.com", secret); status != 409 || !strings.Contains(body, "email_exists") {
		t.Fatalf("duplicate: %d %s", status, body)
	}
	if status, _ := request(server.URL, "bad", "short"); status != 422 {
		t.Fatalf("invalid fields: %d", status)
	}
	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			status, _ := request(server.URL, "http-race@example.com", secret)
			statuses <- status
		}()
	}
	wg.Wait()
	close(statuses)
	counts := map[int]int{}
	for status := range statuses {
		counts[status]++
	}
	if counts[201] != 1 || counts[409] != 1 {
		t.Fatalf("concurrent statuses=%v", counts)
	}
	server.Close()
	server = newServer()
	defer server.Close()
	if status, _ := request(server.URL, "buyer@example.com", secret); status != 409 {
		t.Fatalf("account lost after HTTP restart: %d", status)
	}
	response, err := http.Get(server.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatal("health endpoint regressed")
	}
	var count int
	if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM iam.users").Scan(&count); err != nil || count != 2 {
		t.Fatalf("invalid or duplicate users persisted: count=%d err=%v", count, err)
	}
}
