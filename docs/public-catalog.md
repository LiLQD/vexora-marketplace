# Public catalog

Feature 4 of the [catalog roadmap](catalog-roadmap.md). See [ADR 020](adr/020-public-catalog.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`, then publish a [product](products.md). No login is needed:

```sh
curl -i http://localhost:8080/api/v1/catalog/public/products

curl -i 'http://localhost:8080/api/v1/catalog/public/products?category=tui-xach&shop=lua-moi-hcm'

curl -i http://localhost:8080/api/v1/catalog/public/products/PRODUCT_ID
```

## Behavior

- A product is visible while it is published, its shop is approved, and the shop's owner has an active account. All of this is checked on every request.
- Drafts, products of closed shops, and unknown products return the same 404 `product_not_found`.
- The list shows the last published first. Taking a product back and publishing it again does not move it.
- `category` and `shop` take slugs and can be combined. Unknown ones return 404 `category_not_found` or `shop_not_found`.
- **A page holds at most 20 products, and can hold fewer while more follow.** Pass `next_cursor` as `?cursor=`, with the same filters, until it is `null`.
- Products that are sold out stay visible with `in_stock: false`. The exact number is only for the seller.
- If the shop or its owner cannot be checked, the answer is 503.

## Known limits

- Products published before this feature have their creation date as `published_at`.
- Products without a category appear only without a category filter.
- A product published while someone browses appears when they start again at the first page.
- There is no search, no sorting by price, no cache, and no request limit.
