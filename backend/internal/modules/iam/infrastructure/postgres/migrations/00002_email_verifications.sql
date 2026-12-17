-- +goose Up
ALTER TABLE iam.users DROP CONSTRAINT users_status_check;
ALTER TABLE iam.users ADD CONSTRAINT users_status_check CHECK (status IN ('pending_verification', 'active'));
CREATE TABLE iam.email_verifications (
    user_id UUID PRIMARY KEY REFERENCES iam.users(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    delivery_state TEXT NOT NULL CHECK (delivery_state IN ('sending', 'sent', 'failed')),
    CHECK (expires_at > created_at)
);

-- +goose Down
DROP TABLE iam.email_verifications;
-- Destructive rollback: verification activation is part of this feature.
UPDATE iam.users SET status = 'pending_verification', email_verified_at = NULL WHERE status = 'active';
ALTER TABLE iam.users DROP CONSTRAINT users_status_check;
ALTER TABLE iam.users ADD CONSTRAINT users_status_check CHECK (status IN ('pending_verification'));
