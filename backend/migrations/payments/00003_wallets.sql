CREATE TABLE payments.wallets (
    -- A shop in the vendor module, without a foreign key.
    shop_id UUID PRIMARY KEY,
    -- Always the sum of the entries. Both change in one transaction.
    balance BIGINT NOT NULL CONSTRAINT payments_wallets_balance_covered CHECK (balance >= 0),
    updated_at TIMESTAMPTZ NOT NULL
);
--> statement-breakpoint
CREATE TABLE payments.withdrawals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES payments.wallets (shop_id),
    -- Chosen by the client, so that a repeated request finds its withdrawal.
    idempotency_key TEXT NOT NULL,
    amount BIGINT NOT NULL CONSTRAINT payments_withdrawals_amount_positive CHECK (amount > 0),
    bank_name TEXT NOT NULL,
    account_number TEXT NOT NULL,
    account_name TEXT NOT NULL,
    status TEXT NOT NULL CONSTRAINT payments_withdrawals_status_known
        CHECK (status IN ('pending', 'paid', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT payments_withdrawals_idempotency_key UNIQUE (shop_id, idempotency_key)
);
--> statement-breakpoint
-- For the cleanup. It holds only withdrawals that the bank has not answered yet.
CREATE INDEX payments_withdrawals_pending_idx ON payments.withdrawals (updated_at)
    WHERE status = 'pending';
--> statement-breakpoint
-- Every change of a balance. Rows are only ever added.
CREATE TABLE payments.wallet_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES payments.wallets (shop_id),
    -- 'sale' and 'withdrawal_returned' add the amount, the others take it away.
    kind TEXT NOT NULL CONSTRAINT payments_wallet_entries_kind_known
        CHECK (kind IN ('sale', 'commission', 'withdrawal', 'withdrawal_returned')),
    amount BIGINT NOT NULL CONSTRAINT payments_wallet_entries_amount_positive CHECK (amount > 0),
    -- An order in the order module, without a foreign key.
    order_id UUID,
    withdrawal_id UUID REFERENCES payments.withdrawals (id),
    -- Milliseconds, like the positions in page cursors.
    created_at TIMESTAMPTZ(3) NOT NULL,
    -- Nothing counts twice.
    CONSTRAINT payments_wallet_entries_order_once UNIQUE (order_id, kind),
    CONSTRAINT payments_wallet_entries_withdrawal_once UNIQUE (withdrawal_id, kind),
    CONSTRAINT payments_wallet_entries_reason CHECK (
        (kind IN ('sale', 'commission')) = (order_id IS NOT NULL)
        AND (order_id IS NULL) = (withdrawal_id IS NOT NULL)
    )
);
--> statement-breakpoint
CREATE INDEX payments_wallet_entries_shop_idx
    ON payments.wallet_entries (shop_id, created_at DESC, id DESC);
