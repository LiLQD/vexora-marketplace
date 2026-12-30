# Cancelling and expiry

Feature 2 of the [order roadmap](order-roadmap.md). See [ADR 023](adr/023-order-expiry.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, and place an order as described in [checkout](checkout.md).

```sh
curl -i -b cookies.txt -X POST http://localhost:8080/api/v1/orders/ORDER_ID/cancellation
```

To see an order expire without waiting 30 minutes, change its deadline in the local database. Open it with `docker compose --env-file .env -f deployments/docker-compose.yml exec postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"'`. The API cancels it within about 30 seconds and logs `Orders cleaned up`.

```sql
UPDATE orders.orders SET expires_at = now() WHERE id = 'ORDER_ID';
```

## Behavior

- A buyer can cancel an order until it is paid. After that the answer is 409 `order_not_cancellable`.
- Cancelling can be repeated. An order that is already cancelled stays as it is.
- An unpaid order shows `expires_at`, 30 minutes after it was placed. It is then cancelled automatically.
- `cancel_reason` is `buyer` or `expired`.
- The stock is free again at once. The items do not return to the cart.
- The `Idempotency-Key` still belongs to the cancelled order. A new order needs a new key.
- Orders whose checkout never finished are removed after five minutes. Buyers never saw them.
- Limit per process and address: 60 cancellations per minute.

## Known limits

- Expiry can come about 30 seconds late, or later if the API was down.
- Buyers get no email when an order expires.
- Sellers cannot cancel orders.
