ALTER TABLE orders.orders
    -- When a delivered order completes by itself. Set on delivery, and kept afterwards.
    ADD COLUMN completes_at TIMESTAMPTZ(3),
    -- Null for a shipped order whose items may still count as stock.
    ADD COLUMN stock_shipped_at TIMESTAMPTZ;
--> statement-breakpoint
UPDATE orders.orders SET completes_at = statement_timestamp() + interval '7 days'
WHERE status = 'delivered';
--> statement-breakpoint
ALTER TABLE orders.orders
    ADD CONSTRAINT orders_orders_delivered_completes
        CHECK (status <> 'delivered' OR completes_at IS NOT NULL);
--> statement-breakpoint
-- For sellers, who read one state at a time.
CREATE INDEX orders_orders_shop_idx ON orders.orders (shop_id, status, created_at DESC, id DESC);
--> statement-breakpoint
-- For the cleanup. Each holds only orders that still need something.
CREATE INDEX orders_orders_delivered_idx ON orders.orders (completes_at)
    WHERE status = 'delivered';
--> statement-breakpoint
CREATE INDEX orders_orders_unshipped_idx ON orders.orders (updated_at)
    WHERE status IN ('shipping', 'delivered', 'completed') AND stock_shipped_at IS NULL;
