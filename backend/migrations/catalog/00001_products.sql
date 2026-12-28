CREATE TABLE catalog.products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- A shop in the vendor module. There is no foreign key, so the modules can be split.
    shop_id UUID NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    -- Whole VND.
    price BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    -- Milliseconds, so that a JavaScript date holds it exactly.
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT catalog_products_name_length CHECK (char_length(name) BETWEEN 1 AND 120),
    CONSTRAINT catalog_products_description_length
        CHECK (char_length(description) BETWEEN 1 AND 5000),
    CONSTRAINT catalog_products_price_range CHECK (price BETWEEN 1000 AND 1000000000),
    CONSTRAINT catalog_products_status_known CHECK (status IN ('draft', 'published'))
);
--> statement-breakpoint
CREATE INDEX catalog_products_shop_idx ON catalog.products (shop_id, created_at, id);
