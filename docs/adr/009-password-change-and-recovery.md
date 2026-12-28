# ADR 009: Password change and recovery

Status: Accepted

## Context

Users need to change a known password and recover a forgotten one. Either may happen because someone else has the password or a session, so old access must end. Login checks a password outside any transaction, because hashing is slow. A login could therefore check the old password, wait, and open a session after the change.

## Decision

**Sessions.** Both operations store the new hash and delete every session of the user in one transaction. A change also opens one new session for the browser that asked, so the user stays logged in with a new secret. A reset does not log in: the new password must be used once.

**Races.** Login, change, and reset all lock the user row first, then check again what they relied on. Login opens a session only if the stored hash is still the one it checked. A change also requires that hash, and that the session asking for it is still live. No hashing or email happens while the lock is held.

**Reset tokens.** They follow [ADR 005](005-email-verification.md): 32 random bytes, stored hashed, 30 minutes, single use, a 60-second cooldown, and generic answers with padded timing. They live in their own table, so a token works only for its purpose. The two flows share one implementation. A password change deletes a pending reset. Unverified accounts receive no reset email, because verification already sets their password.

**Guessing.** A change needs the current password, so a stolen session is not enough to take the account. Five wrong guesses per user are allowed in 15 minutes. A reset clears the login guesses counted for that address and email, because people who forgot a password have usually just used them up.

**Notification.** After either operation the user gets an email. It is sent after the commit. A failure is logged and does not undo the change.

**One busy code.** Login, verification, change, and reset share two hashing slots per process, so all answer 503 `password_busy` when those are full. This replaces `login_busy` and `verification_busy` for hashing.

## Consequences

Whoever can read the mailbox can take over the account. That is inherent to recovery by email until a second factor exists.

The notification can be lost, like any email here, and a slow mail server delays the response by up to two seconds. Someone with a stolen session can use up the five guesses and block a change for 15 minutes; a reset still works and ends that session. Anyone can use up another address's five reset requests per hour.

A login that loses the race gets the same 401 as a wrong password.

## References

- [OWASP forgot password](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
- [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
