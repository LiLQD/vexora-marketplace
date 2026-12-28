# Account lifecycle

Feature 8 of the [approved IAM roadmap](iam-roadmap.md). See [ADR 013](adr/013-account-lifecycle.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

| Status | Can log in | Set by |
| --- | --- | --- |
| `pending_verification` | No | Registration |
| `active` | Yes | Email verification, or an admin who restores the account |
| `suspended` | No | An admin |
| `deactivated` | No | The user |

## Try it

Log in as shown in [login and sessions](sessions.md). These Bash commands do not support `"` or `\` in passwords.

Suspend an account as an admin ([create the first one](roles.md)). `USER_ID` is the `id` from that user's `GET /me`:

```sh
read -r -s -p 'Password: ' password; echo
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/iam/admin/users/USER_ID/status \
  -H 'Content-Type: application/json' \
  --data "{\"status\":\"suspended\",\"reason\":\"Reported for fraud\",\"current_password\":\"${password}\"}"
```

Send `"status":"active"` with a reason to restore it. Close your own account:

```sh
curl -i -b cookies.txt http://localhost:8080/api/v1/iam/me/deactivation \
  -H 'Content-Type: application/json' \
  --data "{\"current_password\":\"${password}\"}"
unset password
rm cookies.txt
```

## Behavior

- Suspending or deactivating ends every session, removes the admin role, and cancels a pending password reset and email change. It applies to the next request.
- Restoring lets the user log in again with the same password. The admin role does not come back.
- Login with the right password returns 403 `account_suspended` or `account_deactivated`. With a wrong one it returns the usual 401.
- A password reset request still gets its generic answer, but no email is sent. The email address stays reserved.
- The last active admin cannot deactivate their account: 409 `last_admin`. Admins cannot change their own status through the admin endpoint: 409 `own_account`. Unverified accounts return 409 `user_not_verified`.
- The reason is required, holds at most 200 characters, and is kept only in `iam.audit_events`. The user is told by email about the change, without the reason. A notice that cannot be sent is logged and does not undo the change.
- Setting the status an account already has changes nothing, and adds no audit entry or email.
- Limits per process: 10 deactivations and 20 status changes per minute per address, and 5 wrong current passwords per 15 minutes per user, shared by every operation that asks for it.
