# ADR 005: Email verification without a delivery queue

Status: Accepted. The SMTP adapter and cancellation behavior are replaced by [ADR 006](006-nestjs-and-drizzle.md). [ADR 007](007-password-at-verification.md) adds the password to confirmation.

## Context

IAM needs ownership verification with safe concurrent confirmation/resend behavior. V1 explicitly excludes queues, transactional outbox, Redis, login, sessions, and frontend work. PostgreSQL and SMTP cannot participate in one atomic commit.

## Decision

Generate 32 random bytes with crypto/rand, encode with unpadded base64url, and persist SHA-256 only. Keep one current token row per user, with a 30-minute lifetime. Reserve issuance in a short PostgreSQL transaction holding the user row lock. A successful reservation immediately replaces any older token. Concurrent requests serialize and at most one reservation succeeds during a 60-second cooldown, measured from reservation time.

Send SMTP after committing. Mark the matching token sent on success. On delivery failure mark only that attempt failed; failed tokens cannot confirm and bypass the resend cooldown. A late completion never changes a newer token. Per-IP and per-normalized-email abuse limits still apply to failed attempts. The reservation expires for cooldown purposes after 60 seconds even if the process crashes or failure cleanup cannot reach PostgreSQL.

Confirmation finds the owner by token hash, locks that user, re-checks the current hash/expiry/state, and consumes the token and activates the pending account in the same transaction. A token in sending or sent state can confirm: possession is proof even if the recipient acts before the SMTP success bookkeeping completes. A later delivery failure cannot undo completed activation. Failed, expired, consumed, and replaced tokens share one invalid-token response.

Syntactically valid request-email operations return identical 202 responses, including unknown/active accounts, cooldown suppression, database errors, and SMTP failures. Bound processing to two seconds, detached delivery bookkeeping to 500 milliseconds, and pad responses to a randomly chosen 3–3.25 second floor measured after body validation, so a slow upload cannot exhaust the padding before account lookup. Limit in-flight padded requests and apply bounded IP/email rate limits before account lookup. Preserve cancellation. This reduces routine timing differences, without claiming constant-time network behavior or complete enumeration resistance (registration already exposes duplicates).

Use a replaceable EmailSender domain port and a stdlib SMTP adapter. Require verified STARTTLS for remote SMTP; plaintext is permitted only to a literal loopback address or localhost without credentials for Mailpit. Set connection deadlines and interrupt I/O on cancellation. Never propagate arbitrary SMTP server replies into logs, since they can echo secrets or message content. Verification tokens are submitted in POST JSON bodies, not URL paths or query strings. No frontend is needed: copy the token from Mailpit into curl/Postman.

## Consequences

No database transaction spans SMTP. SMTP acceptance does not guarantee inbox delivery. A crash between commit and SMTP may lose that email; retry is possible after the cooldown. SMTP can accept a message and lose its acknowledgement; failure cleanup invalidates that token unless it has already been consumed. Replacing a token may invalidate an earlier delivered email even if the new delivery fails. There are no automatic retries, exactly-once delivery, or durable delivery guarantees. Successful sends whose bookkeeping fails remain confirmable until expiry or replacement.

Padding, bounded local rate limits, and concurrency limits trade latency/capacity for simpler V1 abuse controls. They reset per process and can be bypassed across replicas. Timing under overload/failure is not guaranteed indistinguishable. Local Mailpit holds raw tokens in email content; its UI/SMTP ports must bind to localhost. Production delivery configuration requires separate operational validation; no messages to external recipients are sent during repository tests.

## References

- [OWASP email verification](https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html)
- [OWASP token and enumeration guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
