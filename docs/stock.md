# Stock

Feature 2 of the [catalog roadmap](catalog-roadmap.md). See [ADR 018](adr/018-stock-reservations.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

- **Quantity:** what the seller has.
- **Reserved:** the part of it that waits in open orders.
- **Available:** quantity minus reserved. Only this can be sold.

## Try it

Run `make migrate`, then create a product as described in [products](products.md).

```sh
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/catalog/products/PRODUCT_ID/stock \
  -H 'Content-Type: application/json' --data '{"quantity":20,"expected_quantity":0}'
```

Send it again: it succeeds and still says 20. Send it with a `quantity` of 30 and the same `expected_quantity`: it returns 409, because the quantity is no longer 0.

## For sellers

- `expected_quantity` is the quantity the seller last saw. If it is different now, the answer is 409 `stock_changed`.
- Both numbers go from 0 to 1,000,000. The quantity cannot go below what is reserved: 409 `stock_reserved`.
- New products, and products from before this feature, start at 0. A product without stock can be published.
- The owner of a suspended shop can still change the stock.
- Limit per process and address: 60 changes per minute.

## For the order module

Catalog exports `StockReservations`. There is no HTTP endpoint for it, and nothing uses it until `order` exists.

| Call | Effect | Answers |
| --- | --- | --- |
| `reserve(orderId, items)` | Holds every item, or none | `reserved`, `{ short }` with what is available, `order_changed`, `order_closed` |
| `release(orderId)` | Gives the items back | `released`, `already_shipped` |
| `ship(orderId)` | The items leave the stock | `shipped`, `not_reserved` |

- Every call can be repeated, and counts once.
- After `{ short }`, the same order may try again with other items. A released or shipped order cannot reserve again.
- Releasing an order that reserved nothing closes it too, so a reservation that arrives late holds nothing.
- Only published products can be reserved. Taking a product back to draft keeps the reservations it has.

## Known limits

- Reservations do not expire by themselves.
- There is no history of the changes a seller makes.
- Orders for the same product wait for each other briefly.
