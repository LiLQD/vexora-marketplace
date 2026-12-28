# Catalog roadmap

Status: Approved on 2026-12-28. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Products](products.md) | A seller creates, edits, and publishes products with a price | Implemented |
| 2. [Stock](stock.md) | A seller sets quantities, and `order` can reserve them without overselling | Implemented |
| 3. [Categories](categories.md) | Admins manage categories, and sellers choose one per product | Implemented |
| 4. Public catalog | Anyone can view and browse published products, by shop or category | Planned |

Not included in v1: variants such as size or color, images, discounts, and full-text search.

## To settle in later features

- Products published before categories existed can have none. Feature 4 shows them in their shop, but in no category.
- `StockReservations` checks that a product is published, but not its shop. `order` must ask for that before it reserves.
- `order` decides how long a reservation lasts. Catalog never releases one by itself.
- Feature 4 must show a product only while its shop is approved and the shop's owner is active. Publishing checks the shop once, and it can be suspended afterwards.
