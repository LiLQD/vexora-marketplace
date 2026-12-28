ALTER TABLE vendor.shops
    DROP CONSTRAINT vendor_shops_status_known,
    ADD CONSTRAINT vendor_shops_status_known
        CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
    ADD COLUMN suspension_reason TEXT,
    ADD CONSTRAINT vendor_shops_suspension_reason
        CHECK ((status = 'suspended') = (suspension_reason IS NOT NULL)),
    ADD COLUMN approved_at TIMESTAMPTZ;
--> statement-breakpoint
UPDATE vendor.shops SET approved_at = review.reviewed_at
FROM vendor.shop_reviews AS review
WHERE review.shop_id = shops.id AND review.decision = 'approved';
--> statement-breakpoint
ALTER TABLE vendor.shops ADD CONSTRAINT vendor_shops_approved_at
    CHECK ((status IN ('approved', 'suspended')) = (approved_at IS NOT NULL));
--> statement-breakpoint
-- Rows are only ever added. They keep the text that was judged, which the owner may change later.
CREATE TABLE vendor.shop_status_changes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES vendor.shops (id),
    -- A user in the iam module, without a foreign key.
    actor_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('approved', 'suspended')),
    reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
    version INTEGER NOT NULL,
    description TEXT NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL,
    request_id TEXT NOT NULL
);
