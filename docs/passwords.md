# Password change and recovery

Feature 4 of the [approved IAM roadmap](iam-roadmap.md). See [ADR 009](adr/009-password-change-and-recovery.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Start the API and create an active account with the [email verification walkthrough](email-verification.md). If you are upgrading, run `make migrate` first. These commands use Bash and do not support `"` or `\` in passwords.

Change a password you know:

```sh
read -r -s -p 'Current password: ' password; echo
read -r -s -p 'New password: ' new_password; echo
curl -i -c cookies.txt http://localhost:8080/api/v1/iam/sessions \
  -H 'Content-Type: application/json' \
  --data "{\"email\":\"buyer@example.com\",\"password\":\"${password}\"}"
curl -i -b cookies.txt -c cookies.txt -X PUT http://localhost:8080/api/v1/iam/me/password \
  -H 'Content-Type: application/json' \
  --data "{\"current_password\":\"${password}\",\"new_password\":\"${new_password}\"}"
curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me   # 200, with the new session
unset password new_password
rm cookies.txt
```

Recover a forgotten one:

```sh
curl -i http://localhost:8080/api/v1/iam/password-resets \
  -H 'Content-Type: application/json' \
  --data '{"email":"buyer@example.com"}'

# Copy the token from Mailpit at http://127.0.0.1:8025
read -r -s -p 'Token: ' token; echo
read -r -s -p 'New password: ' new_password; echo
curl -i http://localhost:8080/api/v1/iam/password-resets/confirm \
  -H 'Content-Type: application/json' \
  --data "{\"token\":\"${token}\",\"password\":\"${new_password}\"}"
unset token new_password
```

Then [log in](sessions.md) with the new password.

## Behavior

- A change returns 204 with a new session cookie. Every other session ends, and a pending reset or [email change](profile.md) stops working.
- A wrong current password returns 422 `incorrect_password`. If the session ended or the password changed while the request ran, the answer is 401.
- A reset request returns the same 202 after about three seconds, whatever the account state. Only verified accounts get an email. Problems are logged with a fixed `stage`, as for [verification](email-verification.md).
- A confirmed reset returns 200, ends every session, cancels a pending email change, and does not log in. Invalid, expired, used, and replaced tokens all return 422 `invalid_reset_token`. A refused password leaves the token usable.
- Both send a notification. If that fails, the log says so and the new password still applies.
- Limits per process: 10 changes per minute per address; 5 wrong current passwords per 15 minutes per user, shared with email and role changes; 10 reset requests per minute per address and 5 per hour per email; 20 confirmations per minute per address.
