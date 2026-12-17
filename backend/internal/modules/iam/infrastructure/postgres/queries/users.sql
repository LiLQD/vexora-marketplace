-- name: CreateUser :one
INSERT INTO iam.users (email, password_hash)
VALUES ($1, $2)
RETURNING id, email, status, created_at;
