# Vendor roadmap

Status: Approved on 2026-12-28. Each feature needs its own plan and approval.

| Feature | Result | State |
| --- | --- | --- |
| 1. [Shop application](shop-application.md) | A user applies to open a shop, and can see and correct the application | Implemented |
| 2. [Shop review](shop-review.md) | An admin lists applications and approves or rejects them with a reason | Implemented |
| 3. Public shop | Anyone can view an approved shop, its owner can edit it, and an admin can suspend it | Planned |

Not included in v1: shop staff accounts, ratings, bank details, and logo uploads.

## To settle in feature 3

- What happens to a shop whose owner is suspended or deactivated in IAM. An approval can also cross with a suspension, so the public page must check the owner itself.
- How an owner edits an approved shop, which is refused today, and whether an edit needs another review.
