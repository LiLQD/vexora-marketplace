# Catalog roadmap

Status: Approved on 2026-12-28. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Products](products.md) | A seller creates, edits, and publishes products with a price | Implemented |
| 2. [Stock](stock.md) | A seller sets quantities, and `order` can reserve them without overselling | Implemented |
| 3. [Categories](categories.md) | Admins manage categories, and sellers choose one per product | Implemented |
| 4. [Public catalog](public-catalog.md) | Anyone can view and browse published products, by shop or category | Implemented |

Not included in v1: variants such as size or color, images, discounts, and full-text search.

All four features are implemented. The next module is [`cart`](cart.md).

## For the next modules

- `StockReservations` checks that a product is published, but not its shop. `order` must ask vendor's `OpenShops` before it reserves.
- `order` decides how long a reservation lasts. Catalog never releases one by itself.
- `order` must copy the price and name of a product, because sellers can change them at any time.
