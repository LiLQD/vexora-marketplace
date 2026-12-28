-- One row for each user who ever filled a cart. Changes lock it, so that they
-- happen one after another.
CREATE TABLE cart.carts (
    -- A user in the iam module, without a foreign key.
    user_id UUID PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL
);
--> statement-breakpoint
CREATE TABLE cart.items (
    user_id UUID NOT NULL REFERENCES cart.carts (user_id),
    -- A product in the catalog module, without a foreign key.
    product_id UUID NOT NULL,
    -- As last seen by the buyer, for when the product is gone. Prices are never kept.
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL CONSTRAINT cart_items_quantity_range
        CHECK (quantity BETWEEN 1 AND 99),
    added_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, product_id)
);
