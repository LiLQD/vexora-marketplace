# Seller wallet

Feature 3 of the [payment roadmap](payment-roadmap.md). See [ADR 027](adr/027-seller-wallet.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, then [pay](paying.md) for an order, [ship and deliver it](order-fulfilment.md), and confirm the receipt as the buyer. Within about 30 seconds the API logs `Wallets cleaned up`. As the seller:

```sh
curl -b seller.txt http://localhost:8080/api/v1/wallet
curl -b seller.txt http://localhost:8080/api/v1/wallet/entries
curl -i -b seller.txt -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"amount":50000,"bank_name":"ACB","account_number":"0123456789","account_name":"NGUYEN VAN AN"}' \
  http://localhost:8080/api/v1/wallet/withdrawals
curl -b seller.txt http://localhost:8080/api/v1/wallet/withdrawals/WITHDRAWAL_ID
```

There is no real bank. The simulated one accepts every account except `0000000000`, which it rejects.

## Behavior

- A completed order adds its total to the balance and takes off a commission of 5%, rounded down. 150,000 VND become 142,500 VND.
- Orders that completed before this feature are paid too.
- The entries list every change. Their amounts add up to the balance.
- A withdrawal is at least 50,000 VND and leaves the balance at once. It is `pending` until the bank answers.
- `paid` is final. After `rejected` the money is back in the balance.
- Repeat a request with the same `Idempotency-Key` after a lost answer. Other details with that key return 409 `idempotency_key_reused`.
- A suspended shop still earns, but gets 409 `shop_not_approved` when it withdraws.
- Answers show only the last four digits of the account number. Bank details are never logged.
- Limit per process and address: 20 withdrawals per minute.

## Known limits

- A real bank can take days and can return money later. That needs a message from the bank, like the one for payments.
- Account numbers are stored as plain text, like addresses.
- There are no saved accounts, no list of withdrawals apart from the entries, no invoices or taxes, and no view for admins.
- `unpaid` in the log means that a completed order had no payment. That should never happen, and nobody is paid for it.
