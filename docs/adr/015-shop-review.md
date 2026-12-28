# ADR 015: Shop review

Status: Accepted

## Context

An admin reads an application, thinks for some minutes, and then decides. Meanwhile the owner may edit it, or another admin may decide. Approving a text that nobody read would make the review pointless.

## Decision

**The review names a version.** Every edit raises `version`. The admin sends back the one they read, and the decision fails if it is no longer current. This is optimistic locking. Holding a database lock while a person reads would block the owner and keep a connection open. Refusing edits during review would need a "being reviewed" state, and someone to clear it when an admin walks away.

**A short row lock when deciding.** The version check, history entry, and status change happen in one transaction that locks the shop. Edits lock the same row. So an edit is either seen by the check or finds the shop already approved.

**The history keeps the text.** `vendor.shop_reviews` copies the name, slug, and description, because the owner may change them after a rejection. Its key is the shop and version, so the database itself allows one decision per version.

**The owner sees the reason.** A suspension reason stays private ([ADR 013](013-account-lifecycle.md)), but this one exists to be acted on.

**No password.** A review gives nobody new access, unlike a role change ([ADR 012](012-platform-roles.md)). Asking for it on every shop would teach admins to type it without thinking.

**IAM answers one question.** `UserContacts` returns an owner's email and whether the account is active. Vendor does not store the email, which would become outdated when it changes. The SMTP client is shared code, but each module writes its own messages.

**The cursor holds a position.** It contains the time and ID of the last shop on the page. With only the ID, a shop that was rejected and sent back meanwhile would take the reader to the end of the queue. Page numbers would skip shops as others leave the queue.

## Consequences

An owner who keeps editing can delay their own review. An admin then has to read the shop again.

IAM is asked before the transaction, so an account that is suspended at that very moment can still get its shop approved. The same holds for an admin who loses the role during the request. Public pages must therefore check the owner themselves.

An email can be lost, but the result stays visible to the owner.

## References

- [PostgreSQL row locks](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-ROWS)
- [Keyset pagination](https://use-the-index-luke.com/no-offset)
