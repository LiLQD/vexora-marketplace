-- Null for a completed order whose seller may not have the money yet.
ALTER TABLE orders.orders ADD COLUMN seller_credited_at TIMESTAMPTZ;
--> statement-breakpoint
CREATE INDEX orders_orders_uncredited_idx ON orders.orders (updated_at)
    WHERE status = 'completed' AND seller_credited_at IS NULL;
