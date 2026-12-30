# Paying

Feature 1 of the [payment roadmap](payment-roadmap.md). See [ADR 025](adr/025-payments.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

The API does not start without `PAYMENT_WEBHOOK_SECRET`. Copy the local value from `.env.example`, export it, run `make migrate`, and place an order as described in [checkout](checkout.md).

```sh
KEY=$(uuidgen)
curl -i -b cookies.txt http://localhost:8080/api/v1/payments \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $KEY" \
  -d '{"order_id":"ORDER_ID"}'
```

Now play the bank, in a shell with the same settings as the API. Use the `id` and `amount` of the answer:

```sh
make pay PAYMENT=PAYMENT_ID AMOUNT=150000
```

Add `STATUS=failed` to make a payment fail instead. That changes nothing once it is paid. Then look at the result:

```sh
curl -i -b cookies.txt http://localhost:8080/api/v1/payments/PAYMENT_ID
curl -i -b cookies.txt http://localhost:8080/api/v1/orders/ORDER_ID
```

## Behavior

- The amount is the total of the order. The client never sends one.
- An order has one open payment at a time. Starting again returns it. After a failed payment, a new key starts another one.
- An order that is paid, cancelled, or past its 30 minutes is refused: 409 `order_not_payable`.
- Only a signed message from the provider changes a payment. Messages older than five minutes are refused.

| Status | Meaning |
| --- | --- |
| `pending` | The buyer can pay |
| `failed` | No money comes |
| `received` | The money is here, and the order is about to be confirmed |
| `paid` | The order is confirmed |
| `refunding` | Someone asked for a [refund](refunds.md), and it is about to be decided |
| `refund_due` | The money is here but must go back |
| `refunded` | The money went back |

- Money becomes `refund_due` when the order was cancelled, when another payment already paid for it, or when the amount is wrong.
- Money that arrives after the 30 minutes still pays for the order, if it was not cancelled yet.
- If the API stops halfway, the cleanup finishes the payment within about 30 seconds and logs `Payments cleaned up`.
- Limit per process and address: 20 new payments per minute.

## Known limits

- The provider is simulated. No real money moves.
- If a message from the provider never arrives, the payment stays `pending`. The API does not ask for it.
