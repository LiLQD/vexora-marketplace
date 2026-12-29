CREATE TABLE orders.orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- A user in the iam module, without a foreign key.
    buyer_id UUID NOT NULL,
    -- Chosen by the client, so that a repeated request finds its order.
    idempotency_key TEXT NOT NULL,
    -- Buyers never see 'placing' and 'abandoned'.
    status TEXT NOT NULL CONSTRAINT orders_orders_status_known CHECK (status IN (
        'placing', 'abandoned', 'pending_payment', 'confirmed', 'packing', 'shipping',
        'delivered', 'completed', 'cancelled', 'refunded'
    )),
    -- A shop in the vendor module, without a foreign key. Name and slug are copies.
    shop_id UUID NOT NULL,
    shop_name TEXT NOT NULL,
    shop_slug TEXT NOT NULL,
    recipient_name TEXT NOT NULL,
    recipient_phone TEXT NOT NULL,
    recipient_address TEXT NOT NULL,
    total BIGINT NOT NULL CONSTRAINT orders_orders_total_positive CHECK (total > 0),
    -- Milliseconds, like the positions in page cursors.
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT orders_orders_idempotency_key UNIQUE (buyer_id, idempotency_key)
);
--> statement-breakpoint
CREATE INDEX orders_orders_buyer_idx ON orders.orders (buyer_id, created_at DESC, id DESC)
    WHERE status NOT IN ('placing', 'abandoned');
--> statement-breakpoint
-- Copies of what was bought. Later changes to a product do not reach them.
CREATE TABLE orders.items (
    order_id UUID NOT NULL REFERENCES orders.orders (id),
    -- A product in the catalog module, without a foreign key.
    product_id UUID NOT NULL,
    -- Its place in the order, starting at 0.
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    price BIGINT NOT NULL CONSTRAINT orders_items_price_positive CHECK (price > 0),
    quantity INTEGER NOT NULL CONSTRAINT orders_items_quantity_positive CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);
