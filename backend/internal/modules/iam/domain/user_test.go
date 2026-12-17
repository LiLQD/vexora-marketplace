package domain

import (
	"strings"
	"testing"
)

func TestRegistrationRules(t *testing.T) {
	for _, tt := range []struct{ name, email, password, canonical, invalid string }{
		{"normalize", " Buyer+one@EXAMPLE.COM ", "a long unique password", "buyer+one@example.com", ""},
		{"preserve password spaces", "buyer@example.com", "               ", "buyer@example.com", ""},
		{"unicode password", "buyer@example.com", strings.Repeat("界", 15), "buyer@example.com", ""},
		{"missing email", "", "a long unique password", "", "email"},
		{"display name", "Buyer <buyer@example.com>", "a long unique password", "", "email"},
		{"unicode email", "buyer@例子.com", "a long unique password", "", "email"},
		{"bad host", "buyer@-example.com", "a long unique password", "", "email"},
		{"dot local", "buyer..one@example.com", "a long unique password", "", "email"},
		{"oversized local", strings.Repeat("a", 65) + "@example.com", "a long unique password", "", "email"},
		{"short password", "buyer@example.com", "short", "", "password"},
		{"long password", "buyer@example.com", strings.Repeat("a", 129), "", "password"},
		{"invalid UTF8", "buyer@example.com", strings.Repeat("a", 15) + string([]byte{255}), "", "password"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			email, fields := ValidateRegistration(tt.email, tt.password)
			if tt.invalid != "" {
				if fields[tt.invalid] == "" {
					t.Fatalf("expected invalid %s, got %v", tt.invalid, fields)
				}
				return
			}
			if len(fields) != 0 || email != tt.canonical {
				t.Fatalf("email=%q fields=%v", email, fields)
			}
		})
	}
}
