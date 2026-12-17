-- +goose Up
CREATE SCHEMA IF NOT EXISTS iam;
CREATE TABLE iam.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL CHECK (password_hash <> ''),
    status TEXT NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification')),
    email_verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT iam_users_email_key UNIQUE (email),
    CONSTRAINT iam_users_email_canonical CHECK (email = lower(btrim(email)) AND octet_length(email) BETWEEN 3 AND 254)
);

-- +goose Down
DROP TABLE iam.users;
-- Keep the namespace and goose history so down/up remains repeatable.
