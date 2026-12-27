# ADR 004: Registration credentials and email identity

Status: Accepted. [ADR 007](007-password-at-verification.md) moves the password from registration to email verification.

## Context

Email uniqueness and password representation affect existing accounts and future authentication. Public registration also exposes expensive password hashing work.

## Decision

Support conventional ASCII email addresses, trim surrounding whitespace, lowercase the full address, and do not rewrite provider-specific dots or plus tags. Enforce a maximum of 254 bytes overall and 64 bytes for the local part. Reject display names, comments, quoted local parts, and IP-literal domains. Preserve normalized email in a uniquely constrained column.

Use Argon2id version 19 with 19456 KiB memory, two iterations, one lane, 16-byte random salt, and 32-byte output. Store the PHC encoded algorithm, parameters, salt, and hash. Passwords contain 15–128 Unicode code points, with no trimming, normalization, composition rules, or truncation. Reject entries in the versioned blocklist. Bound simultaneous hashes and reject overload. Never log credentials.

Return 409 for an existing email. This deliberately exposes account existence in this portfolio API; document it rather than implying enumeration protection. Register accounts as pending verification without authenticating them.

## Consequences

Case-sensitive email local parts and international email addresses are unsupported. Password hashing has intentional resource cost, bounded per process; multi-instance abuse protection requires a concrete future decision. Parameter encoding allows future hash upgrades. Email verification and authentication remain separate upcoming features.

## References

- [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
