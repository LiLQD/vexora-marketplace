# Login and sessions

Feature 3 of the [approved IAM roadmap](iam-roadmap.md). A verified user logs in with email and password, receives a session cookie, and can log out. See [ADR 008](adr/008-sessions.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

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
curl -i -b cookies.txt -X DELETE http://localhost:8080/api/v1/iam/sessions/current
curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me   # 401
rm cookies.txt
```

`cookies.txt` holds a working session until you log out, so do not commit or share it.

## Behavior

- Login returns 201 with the user. An unknown email, a wrong password, and an unverified account all return 401 `invalid_credentials`.
- Sessions end after 7 days without use, 30 days after login, or at logout. An ended session returns 401 `unauthenticated`.
- Logout returns 204 even without a live session. If the database is unreachable it returns 503 and keeps the cookie, so the client can retry.
- Logging in again from the same browser ends its previous session. Logging in elsewhere does not end other sessions. Listing and revoking them is feature 6.
- Limits: 10 login attempts per minute per address, and 5 per 15 minutes for each address and email together. A successful login resets the second limit, and server failures such as 503 do not count toward it. Two password checks run at a time; others get 503 `password_busy`.
- Requests that a browser sends for another origin return 403 `cross_origin_request`.

## Protecting a route in another module

Import the IAM module, then:

```ts
@Post()
@UseGuards(SessionGuard)
create(@CurrentUser() user: User) {}
```

`SessionGuard` requires a live session and checks the origin of every request other than GET and HEAD, so GET routes must not change anything.
