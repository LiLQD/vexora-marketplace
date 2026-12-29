# Checkout

Feature 1 of the [order roadmap](order-roadmap.md). See [ADR 022](adr/022-checkout.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`. Fill a [cart](cart.md) as a user who does not own the shop, keeping `cookies.txt`. Use the shop's slug, and its `subtotal` from the cart as `expected_total`.

```sh
KEY=$(uuidgen)
curl -i -b cookies.txt http://localhost:8080/api/v1/orders \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $KEY" \
  --data '{"shop":"SHOP_SLUG","recipient_name":"Nguyễn An","phone":"0912 345 678","address":"1 Lê Lợi, Huế","expected_total":300000}'

curl -i -b cookies.txt http://localhost:8080/api/v1/orders
curl -i -b cookies.txt http://localhost:8080/api/v1/orders/ORDER_ID
```

Run the first command again with the same `KEY`: it returns the same order.

## Behavior

- An order takes everything in the cart from one shop, or nothing. Its stock is held at once, and its items leave the cart.
- A product that is no longer public is not ordered. It stays in the cart, and never counted in the total.
- `Idempotency-Key` is required: 16 to 64 letters, digits, hyphens, or underscores. Use a new random one for each checkout, and keep it until there is an answer.
- After a lost answer or a 503, send the same request again. It finishes the order or returns it as it is now.
- After a refusal (409), nothing was ordered, and the same key can be used again:

| Code | Meaning |
| --- | --- |
| `nothing_to_order` | The cart has nothing that this shop offers now |
| `own_shop` | Sellers cannot buy from their own shop |
| `not_enough_stock` | At least one item is short. The cart shows which one |
| `total_changed` | A price or the cart changed. View the cart and confirm the new total |

- `idempotency_key_reused` (409) is different: the key already belongs to an order with other details.
- The phone number must be Vietnamese. It is stored as digits starting with 0.
- An order keeps the names and prices of the moment it was placed.
- The list has the newest first, twenty per page. The recipient is only shown with a single order.
- An order of someone else looks like one that does not exist: 404 `order_not_found`.
- Names, phone numbers, and addresses are never logged.
- Limit per process and address: 20 orders per minute.

## Known limits

- An unpaid order holds its stock without a time limit, and cannot be cancelled yet. That is feature 2.
- Orders stay in `pending_payment` until the `payment` module exists.
- There are no shipping fees, and addresses are free text.
- Sellers cannot see their orders yet. That is feature 3.
