CREATE TABLE iam.email_changes (
    user_id UUID PRIMARY KEY REFERENCES iam.users(id) ON DELETE CASCADE,
    new_email TEXT NOT NULL CHECK (new_email = lower(btrim(new_email)) AND octet_length(new_email) BETWEEN 3 AND 254),
    token_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    delivery_state TEXT NOT NULL CHECK (delivery_state IN ('sending', 'sent', 'failed')),
    CHECK (expires_at > created_at)
);
