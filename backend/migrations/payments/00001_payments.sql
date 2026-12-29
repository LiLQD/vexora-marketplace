CREATE TABLE payments.payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- An order in the order module and a user in the iam module, without foreign keys.
    order_id UUID NOT NULL,
    buyer_id UUID NOT NULL,
    -- Chosen by the client, so that a repeated request finds its payment.
    idempotency_key TEXT NOT NULL,
    -- What the buyer has to pay: the total of the order.
    amount BIGINT NOT NULL CONSTRAINT payments_payments_amount_positive CHECK (amount > 0),
    status TEXT NOT NULL CONSTRAINT payments_payments_status_known CHECK (status IN (
        'pending', 'failed', 'received', 'paid', 'refund_due'
    )),
    -- The provider's own name for the money that arrived.
    transaction_id TEXT CONSTRAINT payments_payments_transaction UNIQUE,
    received_amount BIGINT CONSTRAINT payments_payments_received_positive
        CHECK (received_amount > 0),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT payments_payments_idempotency_key UNIQUE (buyer_id, idempotency_key),
    CONSTRAINT payments_payments_money_recorded CHECK (
        (status IN ('received', 'paid', 'refund_due')) = (transaction_id IS NOT NULL)
        AND (transaction_id IS NULL) = (received_amount IS NULL)
    ),
    -- Another amount can only be given back.
    CONSTRAINT payments_payments_paid_exactly CHECK (
        status NOT IN ('received', 'paid') OR received_amount = amount
    )
);
--> statement-breakpoint
CREATE INDEX payments_payments_order_idx ON payments.payments (order_id);
--> statement-breakpoint
-- One open payment for each order.
CREATE UNIQUE INDEX payments_payments_open ON payments.payments (order_id)
    WHERE status = 'pending';
--> statement-breakpoint
-- Only one payment can pay for an order. The money of any other goes back.
CREATE UNIQUE INDEX payments_payments_paying ON payments.payments (order_id)
    WHERE status IN ('received', 'paid');
--> statement-breakpoint
-- For the cleanup. It holds only payments whose order was not told yet.
CREATE INDEX payments_payments_unsettled_idx ON payments.payments (updated_at)
    WHERE status = 'received';
