# Product reviews

Feature 1 of the [engagement roadmap](engagement-roadmap.md). See [ADR 028](adr/028-product-reviews.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, then [pay](paying.md) for an order, [ship it, and confirm the receipt](order-fulfilment.md) as the buyer. As the same buyer:

```sh
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/engagement/reviews/PRODUCT_ID \
  -H 'Content-Type: application/json' --data '{"rating":5,"text":"Đẹp và bền"}'
curl -i -b cookies.txt http://localhost:8080/api/v1/engagement/reviews/PRODUCT_ID
curl -i -b cookies.txt -X DELETE http://localhost:8080/api/v1/engagement/reviews/PRODUCT_ID
```

Anyone can read, without a login:

```sh
curl -i http://localhost:8080/api/v1/engagement/public/products/PRODUCT_ID/reviews
```

## Behavior

- Only a buyer with a `completed` order that contains the product can review it. Otherwise the answer is 409 `product_not_received`, also for unknown products.
- A rating is a whole number from 1 to 5. The text is optional and holds at most 1,000 characters.
- Each buyer has one review of a product, however often they buy it. `PUT` replaces the whole review, so leaving out the text clears it.
- Editing changes `updated_at`, but not `created_at` or the place in the list. Sending the same review again changes nothing.
- The list shows the newest first, twenty per page. `average_rating` has one decimal and covers all reviews. It is `null` without any.
- Each review has the seller's `reply`, or `null`. Admins can hide a review. Its buyer then sees the `hidden_reason`, but can neither edit nor remove it. See [replies and moderation](review-moderation.md).
- `author_name` is the buyer's [display name](profile.md). It is `null` when they have none, or when their account is suspended or deactivated. The review stays.
- The reviews of a product that is not in the [public catalog](public-catalog.md) return 404 `product_not_found`. Its buyers can still read and change their own.
- Limit per process and address: 30 changes per minute, removals included.

## Known limits

- Removing a review and writing it again gives it a new date, which moves it to the top.
- The catalog does not show ratings, so a client asks for them separately.
- A seller with a second account can buy and review their own product.
- The average is computed for each request. It has not been measured with very many reviews.
