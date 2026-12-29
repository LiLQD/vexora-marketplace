ALTER TABLE orders.orders
    -- When an unpaid order is cancelled. Set when the order is placed, and kept afterwards.
    ADD COLUMN expires_at TIMESTAMPTZ(3),
    ADD COLUMN cancel_reason TEXT CONSTRAINT orders_orders_cancel_reason_known
        CHECK (cancel_reason IN ('buyer', 'expired')),
    -- Null for a cancelled order whose stock may still be held.
    ADD COLUMN stock_released_at TIMESTAMPTZ;
--> statement-breakpoint
UPDATE orders.orders SET expires_at = statement_timestamp() + interval '30 minutes'
WHERE status = 'pending_payment';
--> statement-breakpoint
ALTER TABLE orders.orders
    ADD CONSTRAINT orders_orders_unpaid_expires
        CHECK (status <> 'pending_payment' OR expires_at IS NOT NULL),
    ADD CONSTRAINT orders_orders_cancelled_reason
        CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL));
--> statement-breakpoint
-- For the cleanup. Each holds only orders that still need something.
CREATE INDEX orders_orders_unpaid_idx ON orders.orders (expires_at)
    WHERE status = 'pending_payment';
--> statement-breakpoint
CREATE INDEX orders_orders_unfinished_idx ON orders.orders (created_at)
    WHERE status IN ('placing', 'abandoned');
--> statement-breakpoint
CREATE INDEX orders_orders_unreleased_idx ON orders.orders (updated_at)
    WHERE status = 'cancelled' AND stock_released_at IS NULL;
