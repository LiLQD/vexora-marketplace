package email

import (
	"bufio"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSMTPConfig(t *testing.T) {
	for _, tt := range []struct {
		name  string
		cfg   Config
		valid bool
	}{
		{"local", Config{Address: "127.0.0.1:1025", From: "no-reply@example.com", TLS: "none"}, true},
		{"remote TLS", Config{Address: "smtp.example.com:587", From: "no-reply@example.com", TLS: "starttls", Username: "user", Password: "secret"}, true},
		{"remote cleartext", Config{Address: "smtp.example.com:25", From: "no-reply@example.com", TLS: "none"}, false},
		{"cleartext credentials", Config{Address: "127.0.0.1:25", From: "no-reply@example.com", TLS: "none", Username: "user", Password: "secret"}, false},
		{"bad address", Config{Address: "missing-port", From: "no-reply@example.com", TLS: "none"}, false},
		{"header injection", Config{Address: "127.0.0.1:25", From: "user@example.com\r\nBcc: other@example.com", TLS: "none"}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := NewSMTP(tt.cfg)
			if (err == nil) != tt.valid {
				t.Fatalf("error=%v", err)
			}
		})
	}
}
func smtpFixture(t *testing.T, mode string) (string, <-chan string) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	body := make(chan string, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(3 * time.Second))
		reader := bufio.NewReader(conn)
		fmt.Fprint(conn, "220 local.test ESMTP\r\n")
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				return
			}
			switch {
			case strings.HasPrefix(line, "EHLO") || strings.HasPrefix(line, "HELO"):
				fmt.Fprint(conn, "250 local.test\r\n")
			case strings.HasPrefix(line, "MAIL FROM"):
				fmt.Fprint(conn, "250 OK\r\n")
			case strings.HasPrefix(line, "RCPT TO"):
				if mode == "recipient failure" {
					fmt.Fprint(conn, "550 echoed-secret-token SMTP-password\r\n")
				} else {
					fmt.Fprint(conn, "250 OK\r\n")
				}
			case strings.HasPrefix(line, "DATA"):
				fmt.Fprint(conn, "354 send body\r\n")
				var message strings.Builder
				for {
					line, err = reader.ReadString('\n')
					if err != nil {
						return
					}
					if line == ".\r\n" {
						break
					}
					message.WriteString(line)
				}
				body <- message.String()
				if mode == "data failure" {
					fmt.Fprint(conn, "550 echoed-secret-token SMTP-password\r\n")
				} else {
					fmt.Fprint(conn, "250 queued\r\n")
				}
			case strings.HasPrefix(line, "QUIT"):
				if mode == "quit failure" {
					return
				}
				fmt.Fprint(conn, "221 bye\r\n")
				return
			default:
				fmt.Fprint(conn, "500 invalid\r\n")
			}
		}
	}()
	return listener.Addr().String(), body
}
func TestSMTPDelivery(t *testing.T) {
	for _, mode := range []string{"success", "recipient failure", "data failure", "quit failure", "STARTTLS unavailable"} {
		t.Run(mode, func(t *testing.T) {
			addr, body := smtpFixture(t, mode)
			security := "none"
			if mode == "STARTTLS unavailable" {
				security = "starttls"
			}
			sender, err := NewSMTP(Config{Address: addr, From: "no-reply@example.com", TLS: security})
			if err != nil {
				t.Fatal(err)
			}
			err = sender.SendVerification(context.Background(), "buyer@example.com", "a-canonical-test-token")
			success := mode == "success" || mode == "quit failure"
			if (err == nil) != success {
				t.Fatalf("error=%v", err)
			}
			if err != nil && (strings.Contains(err.Error(), "echoed-secret-token") || strings.Contains(err.Error(), "SMTP-password")) {
				t.Fatal("provider text leaked")
			}
			if success {
				select {
				case message := <-body:
					if !strings.Contains(message, "a-canonical-test-token") || !strings.Contains(message, "POST /api/v1/iam/email-verifications/confirm") {
						t.Fatal("missing verification instructions")
					}
				case <-time.After(time.Second):
					t.Fatal("no email received")
				}
			}
		})
	}
}
func TestSMTPCancellation(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	done := make(chan struct{})
	go func() {
		defer close(done)
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = io.Copy(io.Discard, conn)
	}()
	sender, err := NewSMTP(Config{Address: listener.Addr().String(), From: "no-reply@example.com", TLS: "none"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if err := sender.SendVerification(ctx, "buyer@example.com", "token"); err == nil {
		t.Fatal("cancelled SMTP succeeded")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("cancelled SMTP connection leaked")
	}
}
func TestSMTPRejectsUntrustedTLS(t *testing.T) {
	certificateServer := httptest.NewTLSServer(nil)
	cert := certificateServer.TLS.Certificates[0]
	certificateServer.Close()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(time.Second))
		reader := bufio.NewReader(conn)
		fmt.Fprint(conn, "220 test\r\n")
		reader.ReadString('\n')
		fmt.Fprint(conn, "250-test\r\n250 STARTTLS\r\n")
		reader.ReadString('\n')
		fmt.Fprint(conn, "220 start TLS\r\n")
		tlsConn := tls.Server(conn, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
		_ = tlsConn.Handshake()
	}()
	sender, err := NewSMTP(Config{Address: listener.Addr().String(), From: "no-reply@example.com", TLS: "starttls"})
	if err != nil {
		t.Fatal(err)
	}
	if err := sender.SendVerification(context.Background(), "buyer@example.com", "token"); err == nil {
		t.Fatal("untrusted SMTP TLS accepted")
	}
}
