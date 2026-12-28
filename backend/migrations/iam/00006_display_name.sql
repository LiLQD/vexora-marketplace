ALTER TABLE iam.users ADD COLUMN display_name TEXT
    CONSTRAINT iam_users_display_name_length CHECK (char_length(display_name) BETWEEN 1 AND 50);
