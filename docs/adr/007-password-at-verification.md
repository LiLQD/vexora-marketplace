# ADR 007: Choose the password when verifying the email

Status: Accepted. [ADR 009](009-password-change-and-recovery.md) renames the hashing error to `password_busy`.

## Context

Registration used to accept a password from anyone who typed an email address. An attacker could register a victim's address with a known password and wait for the victim to verify it. Once login exists, the attacker could then sign in to the victim's account. This is known as account pre-hijacking. Verification proves who reads the mailbox, not who chose the password.

## Decision

Registration accepts an email only and creates a pending account without a password. Confirmation accepts the token and a password together. In one transaction it consumes the token, stores the password hash, and activates the account, so only someone who can read the mailbox can set the password.

A database constraint requires every account to be either pending without a password or past verification with one. The migration clears passwords chosen for pending accounts. Their unexpired tokens still work.

Check the password rules first, then whether the token is usable, then hash. A refused password or a busy hasher leaves the token usable, and made-up tokens cannot trigger expensive hashing. Hash before the transaction, so no row lock is held meanwhile. The transaction checks the token again, because it may have been used or replaced in between.

Two alternatives were rejected. Keeping the password at registration and warning users in the email depends on the victim noticing. Forcing a password reset at first login adds a step and needs the recovery feature first.

## Consequences

Both endpoints changed incompatibly. This was acceptable because nothing was released. Registration no longer hashes, so it cannot return `registration_busy`; confirmation returns `verification_busy` instead when hashing is at capacity.

Anyone can still create a pending account for someone else's address, and registration still reveals existing accounts. The owner of that address can request a verification email and take the account. Someone who reads the mailbox, or a forwarded email, can also set the password. Accounts activated before this change keep their password; they exist only in local databases.
