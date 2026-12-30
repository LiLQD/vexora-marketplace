CREATE TABLE engagement.reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- A user in the iam module, without a foreign key.
    buyer_id UUID NOT NULL,
    -- A product in the catalog module, without a foreign key.
    product_id UUID NOT NULL,
    rating SMALLINT NOT NULL CONSTRAINT engagement_reviews_rating_range
        CHECK (rating BETWEEN 1 AND 5),
    -- Empty when the buyer only gave a rating.
    text TEXT NOT NULL,
    -- Milliseconds, like the positions in page cursors. Editing keeps created_at.
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    -- However often someone buys a product, their opinion counts once.
    CONSTRAINT engagement_reviews_buyer_product_key UNIQUE (buyer_id, product_id)
);
--> statement-breakpoint
-- For the public list, and for the average without reading the table.
CREATE INDEX engagement_reviews_product_idx
    ON engagement.reviews (product_id, created_at DESC, id DESC) INCLUDE (rating);
