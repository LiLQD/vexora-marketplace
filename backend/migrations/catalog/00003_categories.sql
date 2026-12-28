CREATE TABLE catalog.categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    -- The category's part of public web addresses. It never changes.
    slug TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT catalog_categories_name_length CHECK (char_length(name) BETWEEN 1 AND 60),
    CONSTRAINT catalog_categories_slug_format
        CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 50),
    CONSTRAINT catalog_categories_slug_key UNIQUE (slug)
);
--> statement-breakpoint
-- Names that differ only in case are the same. The collation is named, so that
-- letters such as Đ do not depend on the settings of the database.
CREATE UNIQUE INDEX catalog_categories_name_key
    ON catalog.categories (lower(name COLLATE "vi-x-icu"));
--> statement-breakpoint
-- Null for drafts, and for products published before categories existed.
ALTER TABLE catalog.products
    ADD COLUMN category_id UUID
    CONSTRAINT catalog_products_category_fkey REFERENCES catalog.categories (id);
--> statement-breakpoint
CREATE INDEX catalog_products_category_idx ON catalog.products (category_id);
