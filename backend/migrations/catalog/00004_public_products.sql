-- When the product was first published. Publishing it again does not move it to the top.
ALTER TABLE catalog.products ADD COLUMN published_at TIMESTAMPTZ(3);
--> statement-breakpoint
-- The real time was not recorded before.
UPDATE catalog.products SET published_at = created_at WHERE status = 'published';
--> statement-breakpoint
ALTER TABLE catalog.products
    ADD CONSTRAINT catalog_products_published_at
    CHECK (status <> 'published' OR published_at IS NOT NULL);
--> statement-breakpoint
CREATE INDEX catalog_products_public_idx
    ON catalog.products (published_at, id) WHERE status = 'published';
--> statement-breakpoint
CREATE INDEX catalog_products_public_category_idx
    ON catalog.products (category_id, published_at, id) WHERE status = 'published';
--> statement-breakpoint
CREATE INDEX catalog_products_public_shop_idx
    ON catalog.products (shop_id, published_at, id) WHERE status = 'published';
