# ADR 010: Email changes

Status: Accepted

## Context

The email address is both the login name and the way to recover a password. Whoever controls it controls the account, so an email change can be used to steal one. The new address may also contain a typo, and someone else may register it at the same moment.

## Decision

**Three proofs.** Asking for a change needs a session and the current password, so a stolen session is not enough. Confirming needs a session of the same user and a token sent to the new address. If a typo sends the token to a stranger, they cannot use it without that session.

**Tokens** follow [ADR 005](005-email-verification.md): 32 random bytes, stored hashed, 30 minutes, single use, one request per minute. They have their own table with the new address, one row per user. The account does not change until confirmation.

**Honest answers.** Verification and recovery hide whether an account exists. Here the user is logged in, so they get clear errors: 409 for a taken address, 429 during the cooldown, and 503 when the token could not be sent. Registration already reveals which addresses exist.

**Telling the old address.** It gets one notice when the change is requested, while the owner can still stop it, and one when it is done. Resetting or changing the password cancels a pending change.

**On confirmation**, one transaction changes the email, ends every session, opens one new session for this browser, and cancels a pending password reset, whose token went to the old mailbox.

**Races.** Every operation locks the user row first and then checks again what it relied on, as in [ADR 009](009-password-change-and-recovery.md). Login now also checks that the email is still the one it looked up. The unique constraint on `iam.users.email` decides who gets an address. The check made when requesting is only an early answer.

**Shared guessing limit.** Email and password changes draw on the same five wrong passwords per user in 15 minutes. Otherwise each new operation would give an attacker more guesses.

## Consequences

Anyone can register an address they do not own without verifying it, which blocks a change to that address. Registration already had this problem, and unverified accounts do not expire yet.

The old address cannot undo a completed change. Its owner needs support, which does not exist yet. Notices can be lost, like any email here.

A user who has lost the password must reset it before changing the email. A user who has also lost the old mailbox cannot recover the account.

## References

- [OWASP: changing a registered email address](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
