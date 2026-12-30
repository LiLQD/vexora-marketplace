# Shop review

Feature 2 of the [vendor roadmap](vendor-roadmap.md). See [ADR 015](adr/015-shop-review.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

| Status | Meaning | What the owner can do |
| --- | --- | --- |
| `pending` | Waiting for review | Edit |
| `rejected` | Refused, with a reason | Edit, which sends it back to `pending` |
| `approved` | Accepted and [public](public-shop.md) | Edit the description |
| `suspended` | [Closed by an admin](public-shop.md), with a reason | Edit the description |

## Try it

Run `make migrate`. Create a shop as shown in [shop application](shop-application.md), then log in as an [admin](roles.md) who does not own it, keeping `cookies.txt`.

```sh
curl -i -b cookies.txt http://localhost:8080/api/v1/vendor/admin/shops
```

Copy the shop's `id` and `version` from the answer:

```sh
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/vendor/admin/shops/SHOP_ID/review \
  -H 'Content-Type: application/json' \
  --data '{"decision":"rejected","version":"VERSION","reason":"Please describe what you sell"}'
```

To approve instead, send `"decision":"approved"` without a reason. A rejected shop has to be edited by its owner first, which also gives it a new `version`.

## Behavior

- The list shows `pending` shops unless `?status=` asks for others, 20 per page, the longest waiting first. Pass `next_cursor` as `?cursor=` for the next page.
- Editing a waiting shop keeps its place. Editing a rejected one sends it to the end.
- A review must name the `version` the admin read. If the owner edited the shop since, it returns 409 `shop_changed` and nothing happens.
- Only waiting shops can be reviewed: 409 `shop_not_pending`. Of two simultaneous decisions, the first counts.
- Admins cannot review their own shop: 409 `own_shop`. A shop cannot be approved while its owner is suspended or deactivated: 409 `owner_not_active`. It can still be rejected.
- A rejection needs a reason of at most 500 characters. The owner sees it in `rejection_reason` and by email. An approval must not have one.
- An email that cannot be sent is logged and does not undo the review. Owners who are not active get none.
- Each decision adds a row to `vendor.shop_reviews` with the admin, reason, time, request ID, and the text that was reviewed. There is no endpoint to read it.
- Limit per process: 30 reviews per minute per address.

## Known limits

- A rejected shop keeps its slug, even if its owner never returns.
- An admin's own shop needs a second admin.
