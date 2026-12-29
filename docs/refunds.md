# Refunds

Feature 2 of the [payment roadmap](payment-roadmap.md). See [ADR 026](adr/026-refunds.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, then place and [pay](paying.md) for an order. As the buyer, or as the seller with their own cookie file:

```sh
curl -i -b cookies.txt -X POST http://localhost:8080/api/v1/orders/ORDER_ID/refund
curl -i -b seller.txt -X POST http://localhost:8080/api/v1/shop-orders/ORDER_ID/refund
```

Within about 30 seconds the API logs `Payments cleaned up`, and the payment is `refunded`:

```sh
curl -i -b cookies.txt http://localhost:8080/api/v1/payments/PAYMENT_ID
```

## Behavior

| Who | Until |
| --- | --- |
| Buyer | The seller starts packing |
| Seller | The order ships |

- Later, or for an unpaid order, the answer is 409 `order_not_refundable`.
- Nobody has to approve a refund, and it cannot be taken back. It is always for the whole amount.
- The order becomes `refunded` and its stock is free again. `refund_reason` is `buyer` or `seller`.
- The request can be repeated. If both sides ask, the first one counts.
- The answer has the status `refund_due`. It becomes `refunded` once the provider has returned the money.
- Money that could not pay for its order goes back without a request: late, additional, or the wrong amount.
- If the provider fails, the API tries again every 30 seconds.
- Limit per process and address: 60 refunds per minute.

## Known limits

- The simulated provider accepts every refund. A refund that a real one accepts and later rejects is not handled.
- There are no partial refunds, returns after shipping, disputes, refunds by admins, or emails.
