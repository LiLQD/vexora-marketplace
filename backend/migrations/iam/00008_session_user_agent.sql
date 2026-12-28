ALTER TABLE iam.sessions ADD COLUMN user_agent TEXT
    CONSTRAINT iam_sessions_user_agent_length CHECK (char_length(user_agent) BETWEEN 1 AND 255);
