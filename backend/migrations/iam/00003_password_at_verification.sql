ALTER TABLE iam.users ALTER COLUMN password_hash DROP NOT NULL;
--> statement-breakpoint
-- Whoever registered chose these passwords, without proving that they own the mailbox.
UPDATE iam.users SET password_hash = NULL, updated_at = CURRENT_TIMESTAMP WHERE status = 'pending_verification';
--> statement-breakpoint
ALTER TABLE iam.users ADD CONSTRAINT iam_users_password_after_verification
    CHECK ((status = 'pending_verification') = (password_hash IS NULL));
