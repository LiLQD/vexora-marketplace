# ADR 008: Opaque sessions in PostgreSQL

Status: Accepted. [ADR 009](009-password-change-and-recovery.md) replaces the codes `login_busy` and, for hashing, `verification_busy` with `password_busy`. [ADR 013](013-account-lifecycle.md) adds login answers for closed accounts.

## Context

Verified users need to log in from a browser, and logging out must take effect at once. A signed token such as a JWT avoids a database read per request, but stays valid until it expires unless the server also tracks revocation, which brings the read back.

## Decision

**Sessions.** Issue an opaque secret of 32 random bytes and store only its SHA-256 digest in `iam.sessions`. A leaked table therefore does not contain usable sessions. A session ends 7 days after its last use and at most 30 days after login, by the database clock. Record use at most every five minutes, so most requests only read. Logout deletes the row. Each login deletes that user's expired sessions, so no background job is needed. It also ends the session whose cookie it replaces, because that browser could no longer log it out.

**Cookie.** `__Host-session` is Secure, HttpOnly, and SameSite=Lax. The `__Host-` prefix stops a sibling subdomain from planting a session. There is no insecure mode for local development, because browsers treat localhost as secure or can use a local HTTPS proxy.

**Cross-site requests.** SameSite=Lax still allows requests from sibling subdomains. Login, logout, and every changing request behind `SessionGuard` are refused when `Sec-Fetch-Site` is anything but `same-origin` or `none`. Older browsers are checked by comparing `Origin` with `Host`. This needs no CSRF tokens or state. Browsers set these headers themselves; clients that send neither are not browsers carrying a victim's cookie.

**Login.** Unknown emails, wrong passwords, and unverified accounts get the same answer after the same password hashing work. Only hashes with the current Argon2id parameters are computed, so a modified row cannot demand arbitrary memory.

**Guessing.** Allow 10 attempts per minute per address, and 5 per 15 minutes for each combination of address and email. A limit per email alone would let anyone lock its owner out. Attempts are counted before the password check, so parallel guesses cannot exceed the limit, and given back when the server fails instead of refusing.

## Consequences

Every authenticated request reads PostgreSQL. A cache can be added behind `SessionRepository` if measurements call for one, but it would have to honor revocation.

A browser frontend must be served from the same origin as the API, for example through a proxy. Another origin, including another subdomain, is refused. The `Origin` fallback for older browsers compares only the host, not `http` against `https`, so production must serve HTTPS only and send HSTS.

Guessing one account from many addresses is slowed only by the hashing capacity. Limits are per process and reset on restart. Two password checks run at a time, so a flood of logins can make others receive 503 `login_busy`. Email verification shares those two slots, so the same flood can make it return 503 `verification_busy`; a separate budget can be added if that happens in practice. Clients behind one proxy share a limit until a trusted-proxy policy exists.

Expired sessions of users who never return stay in the table, unusable. Changing or resetting a password ends that user's sessions ([ADR 009](009-password-change-and-recovery.md)).

## References

- [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
