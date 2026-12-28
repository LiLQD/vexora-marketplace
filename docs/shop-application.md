# Shop application

Feature 1 of the [vendor roadmap](vendor-roadmap.md). See [ADR 014](adr/014-module-boundaries.md) for how the module relates to IAM and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, start the API, and log in as shown in [login and sessions](sessions.md), keeping `cookies.txt`.

```sh
curl -i -b cookies.txt http://localhost:8080/api/v1/vendor/shop \
  -H 'Content-Type: application/json' \
  --data '{"name":"Lua Moi","slug":"lua-moi","description":"Handmade bags from Da Nang"}'

curl -i -b cookies.txt http://localhost:8080/api/v1/vendor/shop

curl -i -b cookies.txt -X PATCH http://localhost:8080/api/v1/vendor/shop \
  -H 'Content-Type: application/json' \
  --data '{"slug":"lua-moi-hcm"}'
rm cookies.txt
```

## Behavior

- Every active user can apply, and has at most one shop. A second application returns 409 `shop_exists`.
- The slug is the shop's part of its web address: 3 to 50 lowercase letters, digits, and single hyphens. It is refused rather than corrected, so nobody gets an address they did not type. Words such as `admin` and `api` are reserved.
- A used slug returns 409 `slug_taken`. A slug becomes free again when its shop changes it.
- The name holds at most 50 characters and the description 500. Both are required and trimmed, and only the description may contain line breaks. Names are not unique.
- `PATCH` changes only the fields it is given. Without any it returns 422.
- Without a shop, `GET` and `PATCH` return 404 `shop_not_found`.
- New shops are `pending` until an admin [reviews](shop-review.md) them. Editing a rejected shop sends it back for review. After approval only the [description](public-shop.md) can change.
- Limits per process: 10 applications and 20 updates per minute per address.

## Known limits

- An application reserves its slug before anyone reviews it. One verified account can hold one slug.
- Deactivating or suspending the owner's account keeps the shop, but [hides](public-shop.md) it.
