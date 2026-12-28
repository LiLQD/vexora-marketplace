-- No foreign keys: history must outlive the accounts it mentions.
CREATE TABLE iam.audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    occurred_at TIMESTAMPTZ NOT NULL,
    action TEXT NOT NULL CHECK (action <> ''),
    -- Null when an operator acted from the command line.
    actor_id UUID,
    target_id UUID NOT NULL,
    details JSONB NOT NULL,
    request_id TEXT
);
