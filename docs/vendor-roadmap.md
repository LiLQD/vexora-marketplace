# Vendor roadmap

Status: Approved on 2026-12-28. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Shop application](shop-application.md) | A user applies to open a shop, and can see and correct the application | Implemented |
| 2. [Shop review](shop-review.md) | An admin lists applications and approves or rejects them with a reason | Implemented |
| 3. [Public shop](public-shop.md) | Anyone can view an approved shop, its owner can edit it, and an admin can suspend it | Implemented |

Not included in v1: shop staff accounts, ratings, bank details, and logo uploads.

All three features are implemented. The next module is `catalog`.

## Left open

- A shop cannot get a new name or slug after approval, and its owner cannot close it.
- Vendor exports `SellerShops`, which says whether a user's shop is approved. The public catalog still needs the full rule of the public page, which also checks the owner's account.
