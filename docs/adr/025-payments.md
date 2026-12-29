# ADR 025: Paying through a provider

Status: Accepted

## Context

A bank or wallet takes the money and reports the result in a message to the API. That message can be forged, arrive twice, arrive late, or arrive in the wrong order. Meanwhile the buyer can cancel the order, or its time can run out. Payments and orders live in different modules, so no transaction covers both.

## Decision

**A simulated provider behind a port.** `PaymentProvider` turns a message into a report, and is the only part that knows its format. The simulated one signs messages like a real one. `make pay` plays the bank from outside, and no endpoint lets a buyer mark a payment as paid. Anyone can run the project without a merchant account. A real provider is another adapter; it will also need a call that starts the payment on its side.

**The signature covers the time and the exact bytes.** It is checked before the body is parsed, in constant time, and expires after five minutes. Without a configured secret every message is refused, and the API does not start.

**The money first, then the order.** The payment is saved as `received` before the order hears of it. Then the order is confirmed, and the payment becomes `paid`. After a crash, the provider's next message or the cleanup continues from `received`. The other direction could confirm an order without any record of its money.

**The state makes messages repeatable**, so no list of seen messages is needed. Each step does nothing when it was already done. A success after a failure counts, because money that arrived matters more than the order of messages. A failure after a success does not.

**One payment pays for an order.** A unique index allows one payment per order in `received` or `paid`. The money of any other becomes `refund_due`. One transaction of the provider can belong to only one payment, which another constraint guarantees.

**The order decides about late money.** Confirming uses the same row lock as cancelling and expiry, so an order is either paid or cancelled. If its time is over but it was not cancelled yet, its stock is still held, and refusing would only cause a refund. A new payment cannot start after the deadline.

Alternatives considered:

- The sandbox of VNPay or MoMo looks more real, but needs an account, private keys, and a public address, and CI could not depend on it.
- Confirming the order when the buyer returns from the payment page is easier, but the buyer controls that request.

## Consequences

Every amount that arrives for a known payment is recorded, including wrong amounts and second payments. The exception is a second transaction for the same payment: it is refused with 409, which the provider sees. A real provider that allows this needs a list of transactions.

Money in `refund_due` goes back as described in [ADR 026](026-refunds.md).

A lost message leaves a payment `pending`. Real providers repeat their messages for hours, and an adapter for one should also ask for the result.
