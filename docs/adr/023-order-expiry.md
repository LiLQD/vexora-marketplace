# ADR 023: Cancelling and expiry

Status: Accepted

## Context

An order holds stock from the moment it is placed ([ADR 022](022-checkout.md)). Buyers change their minds, never pay, or lose their connection halfway. Without an end, each of these orders keeps items from other buyers.

Ending an order touches two modules: the order changes its state, and catalog releases the stock. The process can stop between the two.

## Decision

**The state first, then the stock.** Cancelling changes the order under a row lock, which paying will use too, so an order cannot be both paid and cancelled. Releasing first could give away the items of an order that is paid a moment later.

**The order remembers whether its stock was released.** `stock_released_at` is set after catalog confirms the release. A cancelled order without it is unfinished work that the cleanup finds. Releasing twice changes nothing ([ADR 018](018-stock-reservations.md)).

**Thirty minutes to pay.** The deadline is stored with each order, so changing the rule later does not change orders that already exist. Shorter times free stock sooner, and longer ones suit slow bank transfers.

**Five minutes for unfinished orders.** Checkout takes seconds, so nobody waits for them any more. If the request does come back, it either finishes the order first or finds it removed and can start again. The state decides which.

**A timer in the API.** Every 30 seconds, each process handles up to 100 orders of each kind, and continues at once while more are waiting. Several processes can do this together, because every step checks the state under a lock. They may do some work twice, which is harmless. One order that fails is logged and does not stop the others.

Alternatives considered:

- A separate worker or a job queue adds something to deploy and watch. The use case does not know about the timer, so it can move there later.
- Checking the deadline only when someone reads the order would need no timer, but the stock would stay held until then.
- `pg_cron` would put the rules into SQL and across two schemas.

## Consequences

An order can stay open for about 30 seconds after its deadline, or longer while the API is down. No payment can start after it. Money that arrives late still counts while the order is open, because its stock is still held ([ADR 025](025-payments.md)).

A payment can still arrive for an order that was cancelled. That money is recorded as due back, and refunds have to return it.

Up to 100 orders that fail every time could keep others of the same kind waiting. Each failure is logged as a warning.
