-- Until now nothing could refund an order, so there are no rows to fill in.
ALTER TABLE orders.orders
    -- Who asked for it.
    ADD COLUMN refund_reason TEXT CONSTRAINT orders_orders_refund_reason_known
        CHECK (refund_reason IN ('buyer', 'seller')),
    ADD CONSTRAINT orders_orders_refunded_reason
        CHECK ((status = 'refunded') = (refund_reason IS NOT NULL));
--> statement-breakpoint
DROP INDEX orders.orders_orders_unreleased_idx;
--> statement-breakpoint
CREATE INDEX orders_orders_unreleased_idx ON orders.orders (updated_at)
    WHERE status IN ('cancelled', 'refunded') AND stock_released_at IS NULL;
