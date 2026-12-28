ALTER TABLE vendor.shops
    DROP CONSTRAINT vendor_shops_status_known,
    ADD CONSTRAINT vendor_shops_status_known CHECK (status IN ('pending', 'approved', 'rejected')),
    ADD COLUMN rejection_reason TEXT,
    ADD CONSTRAINT vendor_shops_rejection_reason
        CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
    -- Goes up with every edit, so a review can name the text it is about.
    ADD COLUMN version INTEGER NOT NULL DEFAULT 1,
    -- When the shop last started waiting. Milliseconds, so that a JavaScript date holds it exactly.
    ADD COLUMN submitted_at TIMESTAMPTZ(3);
--> statement-breakpoint
UPDATE vendor.shops SET submitted_at = created_at;
--> statement-breakpoint
ALTER TABLE vendor.shops ALTER COLUMN submitted_at SET NOT NULL;
--> statement-breakpoint
CREATE INDEX vendor_shops_queue_idx ON vendor.shops (status, submitted_at, id);
--> statement-breakpoint
-- Rows are only ever added. They keep the text that was reviewed, which the owner may change later.
CREATE TABLE vendor.shop_reviews (
    shop_id UUID NOT NULL REFERENCES vendor.shops (id),
    version INTEGER NOT NULL,
    -- A user in the iam module, without a foreign key.
    reviewer_id UUID NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
    reason TEXT CHECK (char_length(reason) BETWEEN 1 AND 500),
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL,
    request_id TEXT NOT NULL,
    PRIMARY KEY (shop_id, version),
    CONSTRAINT vendor_shop_reviews_reason CHECK ((decision = 'rejected') = (reason IS NOT NULL))
);
