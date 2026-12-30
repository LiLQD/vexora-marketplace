# Public shop

Feature 3 of the [vendor roadmap](vendor-roadmap.md). See [ADR 016](adr/016-public-shop.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, then create and approve a shop as shown in [shop application](shop-application.md) and [shop review](shop-review.md). Its page needs no login:

```sh
curl -i http://localhost:8080/api/v1/vendor/shops/lua-moi-hcm
```

As an admin who does not own the shop, with `cookies.txt`, suspend it and then restore it. `SHOP_ID` is in `GET /api/v1/vendor/admin/shops?status=approved`. The answer to the suspension has the `version`.

```sh
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/vendor/admin/shops/SHOP_ID/status \
  -H 'Content-Type: application/json' \
  --data '{"status":"suspended","reason":"Reported for fake goods"}'

curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/vendor/admin/shops/SHOP_ID/status \
  -H 'Content-Type: application/json' \
  --data '{"status":"approved","reason":"Description corrected","version":"VERSION"}'
```

## Behavior

- The page shows the name, slug, description, and approval date. It never shows who owns the shop.
- A shop is public while it is `approved` and its owner's account is active. Suspending or deactivating the account hides the shop on the next request, and restoring the account brings it back.
- Everything else returns the same 404 `shop_not_found`.
- After approval the owner can change the description, which is public at once. Another name or slug returns 409 `shop_identity_fixed`.
- Only approved shops can be suspended (409 `shop_not_approved`), and only suspended ones restored (409 `shop_not_suspended`). Admins cannot do either to their own shop: 409 `own_shop`.
- Both need a reason of at most 500 characters. The owner sees why a shop was suspended in `suspension_reason` and by email. The reason for restoring stays in the history.
- Restoring must name the `version` the admin read. If the owner edited the shop since, it returns 409 `shop_changed`. A suspension must not name one.
- An email that cannot be sent is logged and does not undo the change. Owners who are not active get none.
- Each change adds a row to `vendor.shop_status_changes` with the admin, reason, time, request ID, and the description at that time. There is no endpoint to read it.
- Limit per process: 30 changes per minute per address. The public page has no limit of its own.
