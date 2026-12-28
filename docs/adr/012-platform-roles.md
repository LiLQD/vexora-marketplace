# ADR 012: Platform roles

Status: Accepted

## Context

Some actions, such as suspending an account or approving a seller, belong to people who run the platform. Someone has to be the first of them, and there must always be at least one. An admin session is also the most valuable one to steal.

## Decision

**One role.** `iam.user_roles` holds a row per user and role, and only `admin` exists. Permissions can be added when a second kind of staff member needs them. Selling is not a platform role: the vendor module will own it.

**Read on every request.** Roles are loaded in the query that finds the session, so removing one works at once. A copy inside the session or a signed token would stay valid until it was refreshed.

**First admin.** An operator runs a command that needs the database URL. It promotes an account that already verified its email, and refuses once an active admin exists. The alternatives were a default account, whose password tends to stay unchanged, and making the first registered user admin, which is a race that anyone can win.

**Password for every change.** A stolen admin session could otherwise create a second admin and outlive the first. Wrong guesses share the limit of [ADR 009](009-password-change-and-recovery.md) and [ADR 010](010-email-changes.md).

**One change at a time.** "Keep at least one admin" is a rule about several rows. If two admins remove each other, each transaction could lock its own rows, still see the other admin, and leave none. Role changes and the first-admin command therefore take one PostgreSQL advisory lock until they commit. They are rare, so waiting costs nothing. After that the change checks again that the session is live, the password is the one that was checked, and the user is still an admin.

**Audit log.** Each change writes a row to `iam.audit_events` in the same transaction, so there is no change without a record. The table has no foreign keys, because the history must outlive the accounts.

## Consequences

Anything else that can remove an active admin must take the same lock and apply the same rule. Suspension and deactivation do ([ADR 013](013-account-lifecycle.md)).

If every admin loses access to their account, only someone with database access can help. That person could already change the data directly, so the command gives them nothing new.

The database does not stop its own user from editing the audit log. A separate database role could, once there is a deployment.

An admin needs the user's ID, and there is no user search yet.

## References

- [OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- [PostgreSQL advisory locks](https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS)
