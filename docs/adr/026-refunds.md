# ADR 026: Refunds

Status: Accepted

## Context

Money has to go back in two cases: it could not pay for its order ([ADR 025](025-payments.md)), or a paid order ends before it ships. The second case changes the order, the stock, and the payment, in three modules, while the seller may be packing or shipping. Sending money twice is worse than sending it late.

## Decision

**Buyers can refund until packing starts, and sellers until the order ships.** Nobody has to approve. Before packing, nothing is lost for the seller. Afterwards only the seller knows whether the work can be stopped.

**The request is saved first, then the order decides.** The payment becomes `refunding` and remembers who asked. Then the order checks the rule under the same lock as packing and shipping. If it agrees, the payment becomes `refund_due`; otherwise it is `paid` again. After a crash, the cleanup repeats the question. The state of an order only moves forward, so a refused requester is always refused and an old question cannot give a new answer.

Asking the order first would be shorter, but a crash could then leave a refunded order whose payment still says `paid`, and nothing in the payment module would know.

**The order gives its stock back like a cancelled one** ([ADR 023](023-order-expiry.md)): first the state, then the stock, and the order cleanup repairs a crash in between.

**Only the cleanup sends money.** Requests and messages from the provider just record what is owed. There is one place to get right, and a slow provider does not slow down a request. The money leaves up to 30 seconds later.

**A repeated refund carries the same key.** The process can stop after the provider returned the money and before that is recorded, so the request is sent again. The payment's ID is its key, and a provider must return the money only once for each key. Real providers offer this. The other order, recording first, could lose the refund.

Alternatives considered:

- Approval by the seller for each request protects against late changes of mind, but needs a waiting state, a deadline, and more endpoints.
- A separate table of refunds allows partial ones. There is at most one refund for each payment now, so the payment's own state is enough.

## Consequences

Several processes can send the same refund at the same moment, so a real adapter must pass the key on.

A provider that accepts a refund and rejects it later needs another state and another message.

If the provider refuses 100 refunds every time, others wait behind them. Each failure is logged as a warning.
