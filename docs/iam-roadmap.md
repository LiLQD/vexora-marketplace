# Approved IAM roadmap

Approved by the owner on 2026-12-17. Each row is one complete vertical feature, one branch, and one PR. Keep all eight features in this order. Each PR includes its required domain, application, persistence, delivery, documentation, unit, integration, concurrency, and race-condition tests. Do not split PRs by architectural layer.

All endpoint paths below are relative to `/api/v1/iam`.

| Order | Feature | Endpoints | Dependencies |
| --- | --- | --- | --- |
| 1 | Registration | `POST /registrations` | API foundation |
| 2 | Email verification and delivery | `POST /email-verifications`, `POST /email-verifications/confirm` | Registration |
| 3 | Authentication and current identity | `POST /sessions`, `GET /me`, `DELETE /sessions/current` | Registration and verified email |
| 4 | Password change and recovery | `PUT /me/password`, `POST /password-resets`, `POST /password-resets/confirm` | Authentication and email delivery |
| 5 | Profile and email changes | `PATCH /me`, `POST /me/email-changes`, `POST /me/email-changes/confirm` | Authentication and verification |
| 6 | Session management | `GET /me/sessions`, `DELETE /me/sessions/{id}`, `DELETE /me/sessions` | Authentication |
| 7 | Platform roles | `PUT /admin/users/{id}/roles`, initial-admin CLI | Authentication |
| 8 | Account lifecycle | `POST /me/deactivation`, `PUT /admin/users/{id}/status` | Authentication and authorization |

## Platform migration

The backend moved from Go to NestJS under [ADR 006](adr/006-nestjs-and-drizzle.md). Features 1 and 2 were ported with unchanged behavior. The product, security, and data decisions did not change.

## Architecture and boundaries

- NestJS modular monolith with Hexagonal module folders. Domain uses plain TypeScript and Node.js built-ins only; application consumes domain ports. IAM owns the `iam` PostgreSQL schema. Other modules use internal DTO interfaces, without cross-module SQL or foreign keys.
- Drizzle with `pg` for PostgreSQL adapters; explicit, versioned SQL migrations. Use the existing Compose PostgreSQL for development and isolated Testcontainers PostgreSQL containers for integration tests.
- PostgreSQL-backed opaque sessions. Store only hashed session secrets. Production browser cookies are Secure, HttpOnly, SameSite=Lax; protect state changes against CSRF. Implement this with feature 3, not registration.
- Argon2id password hashes with independent cryptographic salts and encoded algorithm parameters. Baseline: 19 MiB, two iterations, one lane. Passwords: 15–128 Unicode characters, no trimming or composition rules, versioned common-password blocklist.
- Canonical email: surrounding whitespace removed, entire ASCII address lowercased, no provider-specific transformations. Database uniqueness is authoritative. Registration returns 409 for an existing email, intentionally exposing account existence; recovery requests use generic responses.
- UUID identifiers, UTC timestamps, request IDs carried through requests and logs. Never log passwords, hashes, session secrets, or verification/recovery tokens.
- Single-use expiring verification/recovery tokens stored hashed and consumed atomically. Credential recovery revokes sessions; suspension blocks authentication immediately.
- Platform user/admin authorization belongs to IAM; storefront ownership and seller approval belong to vendor. Ordinary registrations cannot request privileges.
- Do not add Redis without a concrete requirement. No JWT, Kafka, distributed locking, OAuth, MFA, external identity provider, or frontend work is included in this approved scope.
- Defer k6 and all performance measurements until all eight IAM features are complete. This owner instruction overrides the general per-change benchmarking instruction in AGENTS.md.
- ADRs cover meaningful decisions, not every implementation detail.

## Eventual data model

Create each table only with its feature: `iam.users`, `iam.email_verifications`, `iam.sessions`, `iam.password_resets`, `iam.email_changes`, `iam.user_roles`, `iam.audit_events`. Foreign keys are permitted within IAM only. User profile fields and lifecycle states evolve through later migrations.

## Registration acceptance and resumption

Feature 1 uses branch `feat/iam-registration`. `POST /api/v1/iam/registrations` must create a `pending_verification` account in PostgreSQL through the running API, returning only ID, canonical email, status, and UTC creation time. No email, session, login, privileged role assignment, or later IAM endpoint is added yet.

Include schema/migrations, real hashing, HTTP validation, centralized errors, bounded hashing and request throttling, tests, OpenAPI, and local setup. Confirm persistence after an API restart. Make small Conventional Commits on this one branch and open one PR; never merge it.

Resume by checking the actual branch/PR state and this ordered roadmap. Feature 1 was merged in PR #3. Feature 2 was merged in PR #4; see [its API flow and limitations](email-verification.md). Feature 3 is described in [login and sessions](sessions.md), feature 4 in [password change and recovery](passwords.md), and feature 5 in [profile and email changes](profile.md). Feature 6 is described with [sessions](sessions.md). Feature 7 is described in [platform roles](roles.md). Feature 8, the last one, is described in [account lifecycle](account-lifecycle.md). The deferred k6 and performance measurements come next, once their scope is confirmed. Do not treat this roadmap as authorization to implement later features prematurely.

## Approved feature 2 amendments

32-byte random base64url tokens, SHA-256 storage, 30-minute expiry, 60-second resend cooldown, bounded per-IP/per-normalized-email limits, explicit concurrent resend invalidation, and atomic PostgreSQL consumption/activation. SMTP runs outside transactions behind a sender port. Failed deliveries allow retries. Generic responses and timing mitigation apply. Mailpit ports are localhost-only, and curl/Postman is sufficient without a frontend. Never log raw tokens, token-containing email bodies, or SMTP credentials. Document V1 reliability limits. No queue, outbox, Redis, login, sessions, frontend, or benchmarks in this PR.

## Approved amendments on 2026-12-28

- Registration accepts an email only. The password is chosen when confirming the email, which prevents account pre-hijacking. See [ADR 007](adr/007-password-at-verification.md). This changes features 1 and 2 before feature 3 starts.
- Feature 4: a change keeps the user logged in with a new session, a reset does not log in, and both notify the user by email. See [ADR 009](adr/009-password-change-and-recovery.md).
- Feature 5: a display name is the only profile field. An email change needs the current password, a token sent to the new address, and a session, and ends every other session. See [ADR 010](adr/010-email-changes.md).
- Feature 6: sessions record the browser string but no IP address, and `DELETE /me/sessions` keeps the current session. See [ADR 011](adr/011-session-management.md).
- Feature 7: `admin` is the only role, every role change needs the admin's current password, and changes are recorded in `iam.audit_events`. See [ADR 012](adr/012-platform-roles.md).
- Feature 8: suspension and deactivation remove the admin role, login explains the status to whoever has the password, and only an admin can restore an account. See [ADR 013](adr/013-account-lifecycle.md).
- Feature 3 sessions expire after 7 days idle and 30 days absolute.
