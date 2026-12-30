ALTER TABLE engagement.reviews
    -- The one answer of the seller. Edited in place.
    ADD COLUMN reply TEXT CHECK (char_length(reply) BETWEEN 1 AND 1000),
    ADD COLUMN replied_at TIMESTAMPTZ(3),
    ADD COLUMN reply_updated_at TIMESTAMPTZ(3),
    ADD CONSTRAINT engagement_reviews_reply_complete
        CHECK (num_nulls(reply, replied_at, reply_updated_at) IN (0, 3)),
    -- Only an admin hides or restores a review.
    ADD COLUMN hidden_at TIMESTAMPTZ(3),
    ADD COLUMN hidden_reason TEXT,
    ADD CONSTRAINT engagement_reviews_hidden_reason
        CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL));
--> statement-breakpoint
DROP INDEX engagement.engagement_reviews_product_idx;
--> statement-breakpoint
-- For the public list, and for the average without reading the table. Hidden reviews count for neither.
CREATE INDEX engagement_reviews_product_idx
    ON engagement.reviews (product_id, created_at DESC, id DESC) INCLUDE (rating)
    WHERE hidden_at IS NULL;
--> statement-breakpoint
CREATE INDEX engagement_reviews_hidden_idx
    ON engagement.reviews (hidden_at DESC, id DESC) WHERE hidden_at IS NOT NULL;
--> statement-breakpoint
-- Rows are only ever added. They keep what was judged, because the buyer may change or remove a
-- restored review later. That is also why there is no foreign key to the review.
CREATE TABLE engagement.review_status_changes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id UUID NOT NULL,
    buyer_id UUID NOT NULL,
    product_id UUID NOT NULL,
    -- A user in the iam module, without a foreign key.
    actor_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('hidden', 'visible')),
    reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
    rating SMALLINT NOT NULL,
    text TEXT NOT NULL,
    reply TEXT,
    changed_at TIMESTAMPTZ(3) NOT NULL,
    request_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX engagement_review_status_changes_review_idx
    ON engagement.review_status_changes (review_id, changed_at DESC, id DESC);
