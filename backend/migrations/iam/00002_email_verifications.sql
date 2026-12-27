ALTER TABLE iam.users DROP CONSTRAINT users_status_check;
--> statement-breakpoint
ALTER TABLE iam.users ADD CONSTRAINT users_status_check CHECK (status IN ('pending_verification', 'active'));
--> statement-breakpoint
CREATE TABLE iam.email_verifications (
    user_id UUID PRIMARY KEY REFERENCES iam.users(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    delivery_state TEXT NOT NULL CHECK (delivery_state IN ('sending', 'sent', 'failed')),
    CHECK (expires_at > created_at)
);
