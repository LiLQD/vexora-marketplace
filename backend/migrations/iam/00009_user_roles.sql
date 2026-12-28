-- Accounts without a row are ordinary users.
CREATE TABLE iam.user_roles (
    user_id UUID NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CONSTRAINT iam_user_roles_known CHECK (role IN ('admin')),
    granted_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, role)
);
