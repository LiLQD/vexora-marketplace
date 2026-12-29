ALTER TABLE payments.payments
    DROP CONSTRAINT payments_payments_status_known,
    DROP CONSTRAINT payments_payments_money_recorded,
    DROP CONSTRAINT payments_payments_paid_exactly,
    -- Who asked for the refund. Null when nobody had to.
    ADD COLUMN refund_by TEXT CONSTRAINT payments_payments_refund_by_known
        CHECK (refund_by IN ('buyer', 'seller')),
    ADD CONSTRAINT payments_payments_status_known CHECK (status IN (
        'pending', 'failed', 'received', 'paid', 'refunding', 'refund_due', 'refunded'
    )),
    ADD CONSTRAINT payments_payments_money_recorded CHECK (
        (status NOT IN ('pending', 'failed')) = (transaction_id IS NOT NULL)
        AND (transaction_id IS NULL) = (received_amount IS NULL)
    ),
    -- Another amount can only be given back.
    ADD CONSTRAINT payments_payments_paid_exactly CHECK (
        status NOT IN ('received', 'paid', 'refunding') OR received_amount = amount
    ),
    ADD CONSTRAINT payments_payments_refund_asked CHECK (
        status <> 'refunding' OR refund_by IS NOT NULL
    );
--> statement-breakpoint
DROP INDEX payments.payments_payments_paying;
--> statement-breakpoint
CREATE UNIQUE INDEX payments_payments_paying ON payments.payments (order_id)
    WHERE status IN ('received', 'paid', 'refunding');
--> statement-breakpoint
DROP INDEX payments.payments_payments_unsettled_idx;
--> statement-breakpoint
-- For the cleanup. It holds only payments that still need something.
CREATE INDEX payments_payments_unfinished_idx ON payments.payments (status, updated_at)
    WHERE status IN ('received', 'refunding', 'refund_due');
