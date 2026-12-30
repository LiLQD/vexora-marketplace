# Replies and moderation

Feature 2 of the [engagement roadmap](engagement-roadmap.md). See [ADR 029](adr/029-review-moderation.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Write a [product review](product-reviews.md) first. The public list shows its `id`. As the seller of the product:

```sh
curl -i -b seller.txt -X PUT http://localhost:8080/api/v1/engagement/seller/reviews/REVIEW_ID/reply \
  -H 'Content-Type: application/json' --data '{"text":"Cảm ơn bạn!"}'
curl -i -b seller.txt -X DELETE http://localhost:8080/api/v1/engagement/seller/reviews/REVIEW_ID/reply
```

As an [admin](roles.md):

```sh
curl -i -b admin.txt -X PUT http://localhost:8080/api/v1/engagement/admin/reviews/REVIEW_ID/status \
  -H 'Content-Type: application/json' --data '{"status":"hidden","reason":"Contains a phone number"}'
curl -i -b admin.txt http://localhost:8080/api/v1/engagement/admin/reviews
curl -i -b admin.txt http://localhost:8080/api/v1/engagement/admin/reviews/REVIEW_ID
```

Send `"status":"visible"` to restore it, also with a reason.

## Replies

- Only the seller of the product can answer, and only while their shop is approved. Otherwise the answer is 409 `shop_not_approved`, or 404 `review_not_found` for reviews of other shops.
- Each review has one reply of 1 to 1,000 characters. `PUT` replaces it. Editing changes `updated_at`, but not `created_at`.
- The reply stays when the buyer edits the review, so compare the dates. It goes when the review is removed.
- It works while the product is not published, and not while the review is hidden.

## Moderation

- A hidden review leaves the public list, the count, and the average.
- Its buyer still reads it, with the `hidden_reason`. Editing and removing return 409 `review_hidden` until an admin restores it.
- Admins cannot decide about their own review (`own_review`) or about reviews of their own shop (`own_shop`).
- The list has the hidden reviews, the latest hidden first, twenty per page. A single review also shows its latest fifty changes, with the rating, text, and reply as they were judged.
- Limits per process and address: 30 reply changes and 30 status changes per minute.

## Known limits

- Users cannot report a review, so admins have to find bad ones themselves.
- A bad reply can only be hidden together with its review. Otherwise the shop can be [suspended](public-shop.md).
- Nobody is told by email that a review was answered or hidden.
- The history of a review that its buyer removed stays in the database, but the API does not show it.
