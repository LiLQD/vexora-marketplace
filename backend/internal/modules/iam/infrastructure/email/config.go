package email

import "os"

func ConfigFromEnv() Config {
	value := func(key, fallback string) string {
		if v, ok := os.LookupEnv(key); ok {
			return v
		}
		return fallback
	}
	return Config{Address: value("SMTP_ADDR", "127.0.0.1:1025"), From: value("SMTP_FROM", "no-reply@vexora.local"), TLS: value("SMTP_TLS", "none"), Username: os.Getenv("SMTP_USERNAME"), Password: os.Getenv("SMTP_PASSWORD")}
}
