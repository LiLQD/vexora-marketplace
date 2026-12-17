//go:build integration

package testmail

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/domain"
	"github.com/LiLQD/vexora-marketplace/backend/internal/modules/iam/infrastructure/email"
	"github.com/moby/moby/api/types/container"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"
)

func Start(t *testing.T) (email.Config, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	opts := []testcontainers.ContainerCustomizer{testcontainers.WithExposedPorts("1025/tcp", "8025/tcp"), testcontainers.WithCmd("--disable-version-check", "--smtp-disable-rdns"), testcontainers.WithWaitStrategy(wait.ForHTTP("/readyz").WithPort("8025/tcp"))}
	smtpAddr, apiURL := "", ""
	if os.Getenv("IAM_TEST_HOST_NETWORK") == "1" {
		port := func() string {
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer l.Close()
			return fmt.Sprint(l.Addr().(*net.TCPAddr).Port)
		}
		smtpPort, httpPort := port(), port()
		smtpAddr = "127.0.0.1:" + smtpPort
		apiURL = "http://127.0.0.1:" + httpPort
		opts = []testcontainers.ContainerCustomizer{testcontainers.WithHostConfigModifier(func(config *container.HostConfig) { config.NetworkMode = "host" }), testcontainers.WithCmd("--smtp", smtpAddr, "--listen", "127.0.0.1:"+httpPort, "--disable-version-check", "--smtp-disable-rdns"), testcontainers.WithWaitStrategy(wait.ForHTTP("/readyz").WithPort(httpPort + "/tcp"))}
	}
	c, err := testcontainers.Run(ctx, "axllent/mailpit:v1.35.1", opts...)
	if err != nil {
		t.Fatalf("start isolated Mailpit (Docker required): %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := c.Terminate(ctx); err != nil {
			t.Errorf("terminate Mailpit: %v", err)
		}
	})
	if smtpAddr == "" {
		host, err := c.Host(ctx)
		if err != nil {
			t.Fatal(err)
		}
		smtpPort, err := c.MappedPort(ctx, "1025/tcp")
		if err != nil {
			t.Fatal(err)
		}
		httpPort, err := c.MappedPort(ctx, "8025/tcp")
		if err != nil {
			t.Fatal(err)
		}
		smtpAddr = net.JoinHostPort(host, smtpPort.Port())
		apiURL = "http://" + net.JoinHostPort(host, httpPort.Port())
	}
	return email.Config{Address: smtpAddr, From: "no-reply@vexora.local", TLS: "none"}, apiURL
}
func Tokens(t *testing.T, apiURL string) []string {
	t.Helper()
	client := &http.Client{Timeout: 2 * time.Second}
	defer client.CloseIdleConnections()
	response, err := client.Get(apiURL + "/api/v1/messages")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var messages struct{ Messages []struct{ ID string } }
	if err := json.NewDecoder(response.Body).Decode(&messages); err != nil {
		t.Fatal(err)
	}
	tokens := []string{}
	for _, message := range messages.Messages {
		response, err := client.Get(apiURL + "/api/v1/message/" + message.ID)
		if err != nil {
			t.Fatal(err)
		}
		var content struct{ Text string }
		err = json.NewDecoder(response.Body).Decode(&content)
		response.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		for _, word := range strings.Fields(content.Text) {
			if _, valid := domain.VerificationDigest(word); valid {
				tokens = append(tokens, word)
			}
		}
	}
	return tokens
}
