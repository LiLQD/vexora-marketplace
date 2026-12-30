# Login and sessions

Features 3 and 6 of the [approved IAM roadmap](iam-roadmap.md). A verified user logs in with email and password, receives a session cookie, can log out, and can see and end their other sessions. See [ADR 008](adr/008-sessions.md) and [ADR 011](adr/011-session-management.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Start the API and create an active account with the [email verification walkthrough](email-verification.md). If you are upgrading, run `make migrate` first.

The cookie is `Secure`, and curl does not send such cookies over plain HTTP to an IP address. Use `localhost`, which it treats as secure. In Bash:

```sh
read -r -s -p 'Password: ' password; echo
curl -i -c cookies.txt http://localhost:8080/api/v1/iam/sessions \
  -H 'Content-Type: application/json' \
  --data "{\"email\":\"buyer@example.com\",\"password\":\"${password}\"}"
unset password

curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me
curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me/sessions
curl -i -b cookies.txt -X DELETE http://localhost:8080/api/v1/iam/me/sessions/SESSION_ID   # one that is not `current`; ending that logs you out
curl -i -b cookies.txt -X DELETE http://localhost:8080/api/v1/iam/me/sessions              # all except this one
curl -i -b cookies.txt -X DELETE http://localhost:8080/api/v1/iam/sessions/current
curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me   # 401
rm cookies.txt
```

`cookies.txt` holds a working session until you log out, so do not commit or share it.

## Behavior

- Login returns 201 with the user. An unknown email, a wrong password, and an unverified account all return 401 `invalid_credentials`. With the right password, a closed account returns 403 `account_suspended` or `account_deactivated`; see [account lifecycle](account-lifecycle.md).
- Sessions end after 7 days without use, 30 days after login, or at logout. An ended session returns 401 `unauthenticated`.
- Logout returns 204 even without a live session. If the database is unreachable it returns 503 and keeps the cookie, so the client can retry.
- Logging in again from the same browser ends its previous session. Logging in elsewhere does not end other sessions.
- Limits: 10 login attempts per minute per address, and 5 per 15 minutes for each address and email together. A successful login resets the second limit, and server failures such as 503 do not count toward it. Two password checks run at a time; others get 503 `password_busy`.
- Requests that a browser sends for another origin return 403 `cross_origin_request`.

## Seeing and ending sessions

- `GET /me/sessions` lists live sessions: the current one first, then the most recently used, at most 100. `last_used_at` can be up to five minutes old.
- `user_agent` is what the client called itself when the session was opened, cut to 255 characters. It can be faked, so treat it as a hint and escape it before showing it. It is null when the client sent none and for sessions opened before this feature.
- `DELETE /me/sessions/{id}` ends one session. Ending the current one is a logout. Unknown, ended, and malformed IDs and those of other users all return 404 `session_not_found`.
- `DELETE /me/sessions` ends every session except the current one, including any beyond the 100 listed.
- Both need no password and are limited together to 30 per minute per address.

## Protecting a route in another module

Import the IAM module, then:

```ts
@Post()
@UseGuards(SessionGuard)
create(@CurrentUser() user: User) {}
```

For admins only, use `AdminGuard` instead; see [platform roles](roles.md).

`SessionGuard` requires a live session and checks the origin of every request other than GET and HEAD, so GET routes must not change anything.
