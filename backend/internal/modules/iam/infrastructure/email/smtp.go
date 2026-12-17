package email

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/mail"
	"net/smtp"
	"strings"
	"time"
)

type Config struct{ Address, From, TLS, Username, Password string }
type SMTP struct {
	config Config
	host   string
}

func NewSMTP(cfg Config) (*SMTP, error) {
	host, port, err := net.SplitHostPort(cfg.Address)
	if err != nil || host == "" || port == "" {
		return nil, fmt.Errorf("SMTP_ADDR must include host and port")
	}
	from, err := mail.ParseAddress(cfg.From)
	if err != nil || from.Address != cfg.From || strings.ContainsAny(cfg.From, "\r\n") {
		return nil, fmt.Errorf("SMTP_FROM must be a plain email address")
	}
	if cfg.TLS != "starttls" && cfg.TLS != "none" {
		return nil, fmt.Errorf("SMTP_TLS must be starttls or none")
	}
	if cfg.TLS == "none" {
		ip := net.ParseIP(host)
		if (host != "localhost" && (ip == nil || !ip.IsLoopback())) || cfg.Username != "" || cfg.Password != "" {
			return nil, fmt.Errorf("plaintext SMTP is allowed only on loopback without credentials")
		}
	}
	if (cfg.Username == "") != (cfg.Password == "") {
		return nil, fmt.Errorf("SMTP username and password must be configured together")
	}
	return &SMTP{config: cfg, host: host}, nil
}

// Errors contain fixed stage names only: SMTP server replies may echo secrets.
func (s *SMTP) SendVerification(ctx context.Context, email, token string) error {
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email || strings.ContainsAny(email+token, "\r\n") {
		return fmt.Errorf("invalid verification email payload")
	}
	conn, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp", s.config.Address)
	if err != nil {
		return fmt.Errorf("SMTP connection failed")
	}
	defer conn.Close()
	deadline := time.Now().Add(2 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if err := conn.SetDeadline(deadline); err != nil {
		return fmt.Errorf("SMTP deadline failed")
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	client, err := smtp.NewClient(conn, s.host)
	if err != nil {
		return fmt.Errorf("SMTP greeting failed")
	}
	defer client.Close()
	if s.config.TLS == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return fmt.Errorf("SMTP STARTTLS unavailable")
		}
		if err := client.StartTLS(&tls.Config{ServerName: s.host, MinVersion: tls.VersionTLS12}); err != nil {
			return fmt.Errorf("SMTP TLS failed")
		}
	}
	if s.config.Username != "" {
		if err := client.Auth(smtp.PlainAuth("", s.config.Username, s.config.Password, s.host)); err != nil {
			return fmt.Errorf("SMTP authentication failed")
		}
	}
	if err := client.Mail(s.config.From); err != nil {
		return fmt.Errorf("SMTP sender rejected")
	}
	if err := client.Rcpt(email); err != nil {
		return fmt.Errorf("SMTP recipient rejected")
	}
	writer, err := client.Data()
	if err != nil {
		return fmt.Errorf("SMTP data rejected")
	}
	message := "From: " + s.config.From + "\r\nTo: " + email + "\r\nDate: " + time.Now().UTC().Format(time.RFC1123Z) + "\r\nSubject: Verify your Vexora email\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nYour verification token (valid for 30 minutes):\r\n" + token + "\r\n\r\nSubmit it as the token field in POST /api/v1/iam/email-verifications/confirm.\r\nOnly the most recently requested token is valid.\r\nIf you did not register this account, ignore this email.\r\n"
	if _, err := io.WriteString(writer, message); err != nil {
		_ = writer.Close()
		return fmt.Errorf("SMTP message write failed")
	}
	if err := writer.Close(); err != nil {
		return fmt.Errorf("SMTP message was not accepted")
	}
	// DATA acknowledgement is the acceptance boundary. QUIT failures must not invalidate it.
	_ = client.Quit()
	return nil
}
