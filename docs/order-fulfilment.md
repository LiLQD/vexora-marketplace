# Fulfilment

Feature 3 of the [order roadmap](order-roadmap.md). See [ADR 024](adr/024-order-fulfilment.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, and place an order as described in [checkout](checkout.md). Nothing can pay for it until the `payment` module exists, so mark it as paid in the local database:

```sql
UPDATE orders.orders SET status = 'confirmed' WHERE id = 'ORDER_ID' AND status = 'pending_payment';
```

As the seller, with their own cookie file. Repeat the last command with `shipping` and `delivered`:

```sh
curl -i -b seller.txt 'http://localhost:8080/api/v1/shop-orders?status=confirmed'
curl -i -b seller.txt http://localhost:8080/api/v1/shop-orders/ORDER_ID
curl -i -b seller.txt -X PUT http://localhost:8080/api/v1/shop-orders/ORDER_ID/status \
  -H 'Content-Type: application/json' -d '{"status":"packing"}'
```

As the buyer:

```sh
curl -i -b cookies.txt -X POST http://localhost:8080/api/v1/orders/ORDER_ID/receipt
```

## Behavior

- Sellers see the orders of their shop once they are paid. Any other order is a 404 `order_not_found`.
- The list shows one status at a time, `confirmed` by default, the newest first, twenty per page. The recipient is only shown with a single order.
- The steps are `packing`, `shipping`, and `delivered`. None can be skipped or taken back: 409 `order_status_conflict`. The current one can be repeated.
- Shipping takes the items out of the stock. Until then they are only reserved.
- A suspended shop can still finish its paid orders.
- Buyers confirm the arrival once the order is `shipping` or `delivered`, which completes it. Before that the answer is 409 `order_not_shipped`.
- A delivered order shows `completes_at`, seven days after the delivery. It then completes by itself.
- Limits per process and address: 60 status changes and 60 confirmations per minute.

## Known limits

- Sellers report the delivery themselves. A buyer who disagrees has no way to object in v1.
- An order that is never reported as delivered or confirmed stays in `shipping`.
- There are no carriers, tracking numbers, or emails.
- Completion can come about 30 seconds late, or later if the API was down.
