ALTER TABLE iam.users DROP CONSTRAINT users_status_check;
--> statement-breakpoint
ALTER TABLE iam.users ADD CONSTRAINT users_status_check
    CHECK (status IN ('pending_verification', 'active', 'suspended', 'deactivated'));
