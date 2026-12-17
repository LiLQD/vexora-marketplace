//go:build integration

package iamhttp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/application"
	iamhttp "github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/delivery/http"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/email"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/email/testmail"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/password"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/postgres/testdb"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/httpserver"
	"github.com/LiLQD/vexora-marketplace/backend/internal/shared/logger"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Prove SMTP executes after the reservation transaction releases its user lock.
type unlockedSender struct {
	pool   *pgxpool.Pool
	sender domain.EmailSender
}

func (s unlockedSender) SendVerification(ctx context.Context, address, token string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "SELECT id FROM iam.users WHERE email=$1 FOR UPDATE NOWAIT", address); err != nil {
		return err
	}
	if err := tx.Rollback(ctx); err != nil {
		return err
	}
	return s.sender.SendVerification(ctx, address, token)
}
func TestVerificationHTTPPostgresSMTP(t *testing.T) {
	pool, _ := testdb.Start(t)
	mailConfig, mailAPI := testmail.Start(t)
	repository := postgres.New(pool)
	var logs bytes.Buffer
	log := logger.New(&logs, slog.LevelInfo)
	sender, err := email.NewSMTP(mailConfig)
	if err != nil {
		t.Fatal(err)
	}
	newServer := func(sender domain.EmailSender) *httptest.Server {
		register := iamhttp.New(application.NewRegister(repository, password.New()), log)
		verify := iamhttp.NewVerification(application.NewRequestVerification(repository, unlockedSender{pool: pool, sender: sender}), application.NewConfirmVerification(repository), log)
		return httptest.NewServer(httpserver.NewHandler(log, register.RegisterRoutes, verify.RegisterRoutes))
	}
	server := newServer(sender)
	defer server.Close()
	client := &http.Client{Timeout: 6 * time.Second}
	defer client.CloseIdleConnections()
	post := func(base, path string, body any) (int, string) {
		t.Helper()
		data, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, base+"/api/v1/iam/"+path, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Request-ID", "verification-integration")
		response, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		if response.Header.Get("X-Request-ID") != "verification-integration" {
			t.Fatal("missing request ID")
		}
		return response.StatusCode, string(raw)
	}
	status, _ := post(server.URL, "registrations", map[string]string{"email": "verify@example.com", "password": "a unique long passphrase"})
	if status != 201 {
		t.Fatalf("registration status=%d", status)
	}
	status, generic := post(server.URL, "email-verifications", map[string]string{"email": " Verify@EXAMPLE.COM "})
	if status != 202 {
		t.Fatalf("request status=%d", status)
	}
	tokens := testmail.Tokens(t, mailAPI)
	if len(tokens) != 1 {
		t.Fatalf("delivered token count=%d (SMTP may hold DB lock)", len(tokens))
	}
	token := tokens[0]
	digest, _ := domain.VerificationDigest(token)
	var stored []byte
	var minutes bool
	if err := pool.QueryRow(context.Background(), "SELECT token_hash, expires_at-created_at=interval '30 minutes' FROM iam.email_verifications").Scan(&stored, &minutes); err != nil || !bytes.Equal(stored, digest[:]) || !minutes {
		t.Fatalf("hash/lifetime persistence: %v", err)
	}
	if status, _ := post(server.URL, "email-verifications/confirm", map[string]string{"token": token}); status != 200 {
		t.Fatalf("confirm=%d", status)
	}
	if status, body := post(server.URL, "email-verifications/confirm", map[string]string{"token": token}); status != 422 || !strings.Contains(body, "invalid_verification_token") {
		t.Fatalf("replay=%d", status)
	}
	for _, address := range []string{"missing@example.com", "verify@example.com"} {
		status, body := post(server.URL, "email-verifications", map[string]string{"email": address})
		if status != 202 || body != generic {
			t.Fatalf("enumeration response differs: %d", status)
		}
	}
	var active bool
	if err := pool.QueryRow(context.Background(), "SELECT status='active' AND email_verified_at IS NOT NULL FROM iam.users WHERE email='verify@example.com'").Scan(&active); err != nil || !active {
		t.Fatalf("not activated: %v", err)
	}
	if len(testmail.Tokens(t, mailAPI)) != 1 {
		t.Fatal("ineligible request sent an email")
	}
	// Real SMTP connection failure releases the cooldown; a good provider can retry immediately.
	if _, err := repository.Create(context.Background(), "retry@example.com", "hash"); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	badConfig := mailConfig
	badConfig.Address = listener.Addr().String()
	listener.Close()
	badSender, err := email.NewSMTP(badConfig)
	if err != nil {
		t.Fatal(err)
	}
	failedServer := newServer(badSender)
	defer failedServer.Close()
	status, body := post(failedServer.URL, "email-verifications", map[string]string{"email": "retry@example.com"})
	if status != 202 || body != generic {
		t.Fatal("SMTP failure leaked to caller")
	}
	var failed bool
	if err := pool.QueryRow(context.Background(), "SELECT delivery_state='failed' FROM iam.email_verifications v JOIN iam.users u ON u.id=v.user_id WHERE u.email='retry@example.com'").Scan(&failed); err != nil || !failed {
		t.Fatalf("failed delivery not recorded: %v", err)
	}
	status, _ = post(server.URL, "email-verifications", map[string]string{"email": "retry@example.com"})
	if status != 202 || len(testmail.Tokens(t, mailAPI)) != 2 {
		t.Fatal("retry after SMTP failure did not deliver")
	}
	// Neither tokens nor provider details reach contextual logs.
	for _, secret := range testmail.Tokens(t, mailAPI) {
		if strings.Contains(logs.String(), secret) {
			t.Fatal("raw token logged")
		}
	}
	if strings.Contains(logs.String(), "SMTP connection failed") {
		t.Fatal("raw provider failure logged")
	}
}
