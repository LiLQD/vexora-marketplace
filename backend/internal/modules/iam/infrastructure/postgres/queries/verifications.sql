-- name: LockVerificationUserByEmail :one
SELECT id, status FROM iam.users WHERE email = $1 FOR UPDATE;

-- name: LockVerificationUserByID :one
SELECT id, status FROM iam.users WHERE id = $1 FOR UPDATE;

-- name: ReserveVerification :one
INSERT INTO iam.email_verifications (user_id, token_hash, created_at, expires_at, delivery_state)
VALUES ($1, $2, statement_timestamp(), statement_timestamp() + INTERVAL '30 minutes', 'sending')
ON CONFLICT (user_id) DO UPDATE
SET token_hash = EXCLUDED.token_hash, created_at = EXCLUDED.created_at,
    expires_at = EXCLUDED.expires_at, consumed_at = NULL, delivery_state = 'sending'
WHERE iam.email_verifications.delivery_state = 'failed'
   OR iam.email_verifications.created_at <= clock_timestamp() - INTERVAL '60 seconds'
RETURNING user_id;

-- name: FinishVerificationDelivery :exec
UPDATE iam.email_verifications SET delivery_state = sqlc.arg(delivery_state)
WHERE token_hash = sqlc.arg(token_hash) AND delivery_state = 'sending' AND consumed_at IS NULL;

-- name: VerificationOwner :one
SELECT user_id FROM iam.email_verifications WHERE token_hash = $1;

-- name: ConsumeVerification :one
UPDATE iam.email_verifications SET consumed_at = clock_timestamp()
WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp()
  AND delivery_state IN ('sending', 'sent')
RETURNING user_id;

-- name: ActivateVerifiedUser :execrows
UPDATE iam.users SET status = 'active', email_verified_at = clock_timestamp(), updated_at = clock_timestamp()
WHERE id = $1 AND status = 'pending_verification';
