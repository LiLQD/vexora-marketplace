CREATE TABLE vendor.shops (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- A user in the iam module. There is no foreign key, so the modules can be split.
    owner_id UUID NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    -- The owner comes first: someone who applies twice is told that they have a shop.
    CONSTRAINT vendor_shops_owner_key UNIQUE (owner_id),
    CONSTRAINT vendor_shops_slug_key UNIQUE (slug),
    CONSTRAINT vendor_shops_name_length CHECK (char_length(name) BETWEEN 1 AND 50),
    CONSTRAINT vendor_shops_slug_format
        CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 50),
    CONSTRAINT vendor_shops_description_length CHECK (char_length(description) BETWEEN 1 AND 500),
    CONSTRAINT vendor_shops_status_known CHECK (status IN ('pending'))
);
