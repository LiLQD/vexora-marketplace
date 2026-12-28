# Categories

Feature 3 of the [catalog roadmap](catalog-roadmap.md). See [ADR 019](adr/019-categories.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`. Log in as an [admin](roles.md), keeping `admin.txt`.

```sh
curl -i -b admin.txt http://localhost:8080/api/v1/catalog/admin/categories \
  -H 'Content-Type: application/json' --data '{"name":"Túi xách","slug":"tui-xach"}'

curl -i http://localhost:8080/api/v1/catalog/categories
```

A seller then sends the `id` as `category_id` when creating or changing a [product](products.md).

## For admins

- Names hold at most 60 characters and are trimmed. Names that differ only in upper or lower case are the same: 409 `name_taken`.
- Slugs hold 3 to 50 lowercase letters, digits, and single hyphens: 409 `slug_taken`. A slug never changes, because it will be part of public links.
- A category that any product uses, drafts included, cannot be deleted: 409 `category_in_use`.
- Limits per process and address, per minute: 30 new categories, 30 changes, and 30 deletions.

## For sellers

- A draft can be without a category. Publishing needs one: 409 `category_required`.
- A category can be replaced, but not removed.
- Products published before categories existed stay published, and can still be edited. Once taken back to draft, they need a category to be published again.

## Known limits

- One level, and one category per product.
- The list is not paged.
- An admin cannot move products to another category, so a category in use can only be renamed.
- There is no history of who changed a category.
