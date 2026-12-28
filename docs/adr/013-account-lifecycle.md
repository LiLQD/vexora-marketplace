# ADR 013: Account lifecycle

Status: Accepted

## Context

Users need to close their account, and admins need to stop one that is being abused. Both must take effect at once. An account can hold several things that give access: sessions, a pending password reset, a pending email change, and the admin role.

## Decision

**Two closed statuses.** `suspended` is set by an admin and `deactivated` by the user, so it stays clear who closed the account. Both block access in the same way, and only an admin can restore either. If users could restore their own account, a thief who knows the password could too.

**Close everything together.** One transaction changes the status, deletes everything that gives access, and writes the audit entry. The session lookup also requires an active account, so a missed row would still not grant access.

**The admin role is removed**, not paused. A restored account may have been closed because it was stolen, so the role is a separate decision.

**Login explains itself, but only to whoever has the password.** The status is checked after the password, so a stranger still cannot tell a closed account from an unknown one. Without this, owners would keep resetting a password that was never the problem.

**One lock.** Both operations take the lock from [ADR 012](012-platform-roles.md), then lock the user row and check the session, password, and role again. An ordinary user who deactivates also takes the lock, because they may be becoming an admin at that moment.

**The last admin.** Deactivation refuses it. Suspension does not need the check: the one who suspends is an active admin and cannot be the target.

**The reason** is required and stays in the audit log. It is not emailed, because it may mention other people or how the abuse was found.

## Consequences

A user who closes their account by mistake needs an admin.

Closing an account deletes nothing. Erasing personal data needs rules for orders and invoices that do not exist yet, and the audit log would then need them too.

Every deactivation waits for role and status changes to finish. They are short and rare. If that changes, the lock can be limited to admins and accounts that are becoming one.

Someone who has the password learns that the account is closed.

## References

- [OWASP authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
