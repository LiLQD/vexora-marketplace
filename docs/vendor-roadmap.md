# Vendor roadmap

Status: Approved on 2026-12-28. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Shop application](shop-application.md) | A user applies to open a shop, and can see and correct the application | Implemented |
| 2. Shop review | An admin lists applications and approves or rejects them with a reason | Planned |
| 3. Public shop | Anyone can view an approved shop, its owner can edit it, and an admin can suspend it | Planned |

Not included in v1: shop staff accounts, ratings, bank details, and logo uploads.

## To settle in later features

- Feature 2 adds statuses. It must then decide what an owner may still change, because today every shop is `pending` and can be edited freely. An edit must not slip in while an admin approves an older version.
- Feature 3 must decide what happens to a shop whose owner is suspended or deactivated in IAM.
