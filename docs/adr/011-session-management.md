# ADR 011: Session management

Status: Accepted

## Context

Users need to see where they are logged in and end sessions they do not recognize. Until now a session stored only its owner, secret hash, and times, so two sessions could not be told apart. Several sessions can act at the same moment, one of them possibly stolen.

## Decision

**What is recorded.** Each session stores the `User-Agent` header sent when it was opened, cut to 255 characters and without control characters. IP addresses are not stored: they are personal data, and behind a proxy they would all be the proxy's address until a trusted-proxy policy exists.

**What is shown.** Only live sessions, with their ID, times, browser string, and whether they are the current one. The ID is a random UUID that grants nothing. The secret and its hash never leave the repository.

**Ending all sessions keeps the current one.** The usual reason is "log out everywhere else", and `DELETE /sessions/current` already ends the current one. Ending the current session by ID also works, and clears its cookie.

**No password.** Ending a session only removes access, and should be quick when something looks wrong.

**One 404** covers malformed, unknown, and ended sessions and those of other users, so nobody can test IDs.

**Races.** Both operations lock the user row and then check that the asking session is still live, like password and email changes ([ADR 009](009-password-change-and-recovery.md)). When two sessions end each other, one wins and the other gets 401. A session that a password or email change has just opened cannot be ended by a request from the one it replaced.

## Consequences

Someone with a stolen session can list the owner's sessions and end them if they act first. The owner can log in again and end the stolen one, or change or reset the password, which ends every other session.

A login that finishes just after the others were ended stays. The user sees it in the list.

The browser string is easy to fake, and hard to read without parsing it. Friendly names are left to a frontend. The number of sessions per user is not limited, so the list shows at most 100.

## References

- [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
