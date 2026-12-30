# Profile and email changes

Feature 5 of the [approved IAM roadmap](iam-roadmap.md). See [ADR 010](adr/010-email-changes.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Start the API and create an active account with the [email verification walkthrough](email-verification.md). If you are upgrading, run `make migrate` first. These commands use Bash and do not support `"` or `\` in passwords.

```sh
read -r -s -p 'Password: ' password; echo
curl -i -c cookies.txt http://localhost:8080/api/v1/iam/sessions \
  -H 'Content-Type: application/json' \
  --data "{\"email\":\"buyer@example.com\",\"password\":\"${password}\"}"

curl -i -b cookies.txt -X PATCH http://localhost:8080/api/v1/iam/me \
  -H 'Content-Type: application/json' \
  --data '{"display_name":"Buyer One"}'

curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me/email-changes \
  -H 'Content-Type: application/json' \
  --data "{\"new_email\":\"new-address@example.com\",\"current_password\":\"${password}\"}"
unset password

# Copy the token sent to new-address@example.com from Mailpit at http://127.0.0.1:8025
read -r -s -p 'Token: ' token; echo
curl -i -b cookies.txt -c cookies.txt http://localhost:8080/api/v1/iam/me/email-changes/confirm \
  -H 'Content-Type: application/json' \
  --data "{\"token\":\"${token}\"}"
unset token
curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me   # 200, with the new email
rm cookies.txt
```

## Behavior

- `display_name` is null until it is set. It is trimmed and holds at most 50 characters. An empty string clears it. Anyone can see it next to the user's [product reviews](product-reviews.md).
- Requesting an email change returns 202 once the mail server accepts the message. The account keeps its old email until the token is confirmed, and the old address is told about the request.
- Confirming needs the token and a session of the same user. It returns 200 with the user and a new session cookie. Every other session ends, a pending password reset stops working, and the old address is told.
- An address that already has an account returns 409 `email_exists`. If someone registers it before the confirmation, the confirmation returns 409 and nothing changes.
- Invalid, expired, used, cancelled, and replaced tokens all return 422 `invalid_email_change_token`.
- If the token cannot be sent, the answer is 503 `email_unavailable` and an immediate retry is allowed. A notice that cannot be sent is only logged.
- Changing or resetting the password cancels a pending email change.
- Limits per process: 20 name updates, 10 change requests, and 20 confirmations per minute per address; one change request per minute per user; 5 emails per hour per user and per new address; 5 wrong current passwords per 15 minutes per user, shared with password and role changes.
