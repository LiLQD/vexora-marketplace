-- Apart from products, so that orders and edits of a product do not wait for each other.
CREATE TABLE catalog.stock (
    product_id UUID PRIMARY KEY REFERENCES catalog.products (id),
    -- What the seller has, including what is reserved for open orders.
    quantity INTEGER NOT NULL DEFAULT 0,
    reserved INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT catalog_stock_quantity_range CHECK (quantity BETWEEN 0 AND 1000000),
    CONSTRAINT catalog_stock_not_oversold CHECK (reserved BETWEEN 0 AND quantity)
);
--> statement-breakpoint
INSERT INTO catalog.stock (product_id) SELECT id FROM catalog.products;
--> statement-breakpoint
CREATE TABLE catalog.reservations (
    -- An order in the order module, without a foreign key.
    order_id UUID PRIMARY KEY,
    status TEXT NOT NULL CONSTRAINT catalog_reservations_status_known
        CHECK (status IN ('reserved', 'released', 'shipped')),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
--> statement-breakpoint
CREATE TABLE catalog.reservation_items (
    order_id UUID NOT NULL REFERENCES catalog.reservations (order_id),
    product_id UUID NOT NULL REFERENCES catalog.products (id),
    quantity INTEGER NOT NULL CONSTRAINT catalog_reservation_items_quantity CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);
