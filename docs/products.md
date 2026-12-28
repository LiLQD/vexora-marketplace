# Products

Feature 1 of the [catalog roadmap](catalog-roadmap.md). See [ADR 017](adr/017-money-and-products.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`. Log in as the owner of an [approved shop](shop-review.md), keeping `cookies.txt`.

```sh
curl -i -b cookies.txt http://localhost:8080/api/v1/catalog/products \
  -H 'Content-Type: application/json' \
  --data '{"name":"Cotton bag","description":"Handmade in Da Nang","price":150000}'
```

Copy the `id` from the answer, and choose a [category](categories.md):

```sh
curl -i -b cookies.txt -X PATCH http://localhost:8080/api/v1/catalog/products/PRODUCT_ID \
  -H 'Content-Type: application/json' --data '{"price":135000,"category_id":"CATEGORY_ID"}'

curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/catalog/products/PRODUCT_ID/status \
  -H 'Content-Type: application/json' --data '{"status":"published"}'

curl -i -b cookies.txt http://localhost:8080/api/v1/catalog/products
```

## Behavior

- New products are `draft`. The owner can publish them and take them back. Published ones are in the [public catalog](public-catalog.md) while the shop is open.
- Creating and publishing need an approved shop: 409 `shop_not_approved`. While a shop is suspended, its owner can still see, edit, and take back products.
- Publishing also needs a [category](categories.md): 409 `category_required`.
- The price is a whole number of VND from 1,000 to 1,000,000,000. In JSON it is a plain integer: `1000.5`, `1e3`, and `"1000"` return 400.
- The name holds at most 120 characters and the description 5,000. Both are required and trimmed, and only the description may contain line breaks.
- `PATCH` changes only the fields it is given. A published product stays published.
- The list shows the newest first, 20 per page, without descriptions. Pass `next_cursor` as `?cursor=` for the next page.
- A product of another shop returns the same 404 `product_not_found` as an unknown one.
- Answers include the [stock](stock.md), which starts at 0.
- Products cannot be deleted, because orders will refer to them.
- Limits per process and address, per minute: 30 new products, 60 updates, and 60 status changes.

## Known limits

- Two edits of the same field at once: the last one wins.
- The number of products per shop is not limited.
