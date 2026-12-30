# Platform roles

Feature 7 of the [approved IAM roadmap](iam-roadmap.md). See [ADR 012](adr/012-platform-roles.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

There is one role, `admin`. Everyone else has an empty `roles` list. Selling needs no role, only an [approved shop](shop-review.md).

## Create the first admin

Register and verify an account with the [email verification walkthrough](email-verification.md). Then, with `DATABASE_URL` exported and migrations applied:

```sh
make first-admin EMAIL=admin@example.com
```

It works only while there is no active admin, and never asks for or sets a password. It exits with an error if the account is unknown or not verified.

## Change roles

Log in as an admin as shown in [login and sessions](sessions.md). `USER_ID` is the `id` from that user's `GET /me`; there is no user search yet. This Bash example does not support `"` or `\` in passwords.

```sh
read -r -s -p 'Password: ' password; echo
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/iam/admin/users/USER_ID/roles \
  -H 'Content-Type: application/json' \
  --data "{\"roles\":[\"admin\"],\"current_password\":\"${password}\"}"
unset password
```

Send `"roles":[]` to remove the role.

## Behavior

- The list replaces the user's roles. It applies to their next request, without a new login.
- Users who are not admins get 403 `admin_required`, whatever they send.
- The last active admin cannot be removed: 409 `last_admin`. Otherwise an admin may give up their own role.
- An unknown or malformed user ID returns 404 `user_not_found`. Giving the role to an unverified user returns 409 `user_not_verified`, and to a suspended or deactivated one 409 `user_not_active`.
- Limits per process: 20 changes per minute per address, and 5 wrong current passwords per 15 minutes per user, shared with password and email changes.
- Each change adds a row to `iam.audit_events` with the time, admin, user, roles before and after, and request ID. A request that changes nothing adds none. There is no endpoint to read it:

```sql
SELECT occurred_at, action, actor_id, target_id, details, request_id
FROM iam.audit_events ORDER BY occurred_at DESC;
```

## Protecting an admin route in another module

Import the IAM module, then:

```ts
@Put()
@UseGuards(AdminGuard)
approve(@CurrentUser() admin: User) {}
```

`AdminGuard` does everything `SessionGuard` does and then requires the role.
