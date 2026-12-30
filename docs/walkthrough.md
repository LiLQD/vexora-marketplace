# Walkthrough

One purchase from an empty database to a paid seller. Every block can be pasted as it is. The [feature guides](../README.md#iam) explain the rules behind each step.

## 1. Start

Follow the [local setup](../README.md#local-setup), which ends with a running API. Then open a second terminal in the repository root. The commands need Bash, curl, and [jq](https://jqlang.org):

```sh
set -a; . ./.env; set +a
API=http://localhost:8080/api/v1
MAIL=http://localhost:${MAILPIT_HTTP_PORT:-8025}/api/v1
PASSWORD='only for this walkthrough'

# call USER METHOD PATH [JSON] [CURL OPTIONS...]
call() {
  curl -sS -b "$1.txt" -X "$2" "$API$3" ${4:+-H 'Content-Type: application/json' -d "$4"} "${@:5}"
}
```

`localhost` matters: curl sends the `Secure` session cookie there, but not to `127.0.0.1`.

## 2. Create three accounts

Registering takes only an email. The password is chosen with the token from the mailbox, here read from Mailpit:

```sh
signup() {
  local email=$1@example.com token
  call "$1" POST /iam/registrations "{\"email\":\"$email\"}" | jq -c '{email, status}'
  call "$1" POST /iam/email-verifications "{\"email\":\"$email\"}" > /dev/null
  sleep 1
  token=$(curl -sS "$MAIL/message/$(curl -sS "$MAIL/search?query=to:$email" | jq -r '.messages[0].ID')" |
    jq -r .Text | grep -oE '[A-Za-z0-9_-]{43}')
  call "$1" POST /iam/email-verifications/confirm "{\"token\":\"$token\",\"password\":\"$PASSWORD\"}" | jq -c
  call "$1" POST /iam/sessions "{\"email\":\"$email\",\"password\":\"$PASSWORD\"}" -c "$1.txt" | jq -c '{email, status}'
}
signup admin; signup seller; signup buyer
make first-admin EMAIL=admin@example.com
call buyer PATCH /iam/me '{"display_name":"An"}' | jq -c '{display_name}'
```

Each account goes from `pending_verification` to `active`. The cookie files hold live sessions, so Git ignores them.

## 3. Open a shop

The seller applies, and the admin approves exactly the version they read:

```sh
SHOP=$(call seller POST /vendor/shop '{"name":"Lúa Mới","slug":"lua-moi","description":"Handmade bags"}' | jq -r .id)
VERSION=$(call admin GET /vendor/admin/shops | jq -r '.shops[0].version')
call admin PUT "/vendor/admin/shops/$SHOP/review" "{\"decision\":\"approved\",\"version\":\"$VERSION\"}" | jq -c '{name, status}'
```

## 4. Publish a product

```sh
CATEGORY=$(call admin POST /catalog/admin/categories '{"name":"Túi xách","slug":"tui-xach"}' | jq -r .id)
PRODUCT=$(call seller POST /catalog/products "{\"name\":\"Túi vải\",\"description\":\"Cotton\",\"price\":150000,\"category_id\":\"$CATEGORY\"}" | jq -r .id)
call seller PUT "/catalog/products/$PRODUCT/stock" '{"quantity":3,"expected_quantity":0}' | jq -c .stock
call seller PUT "/catalog/products/$PRODUCT/status" '{"status":"published"}' | jq -c '{name, status}'
curl -sS "$API/catalog/public/products" | jq -c '.products[] | {name, price, in_stock}'
```

## 5. Buy it

The checkout is sent twice with the same key, as after a lost answer. Both print the same order, and only two of the three bags are reserved:

```sh
call buyer PUT "/cart/items/$PRODUCT" '{"quantity":2}' > /dev/null
KEY=$(uuidgen)
for attempt in 1 2; do
  ORDER=$(call buyer POST /orders '{"shop":"lua-moi","recipient_name":"Nguyễn An","phone":"0912345678","address":"1 Lê Lợi, Huế","expected_total":300000}' \
    -H "Idempotency-Key: $KEY" | jq -r .id)
  echo "$ORDER"
done
call seller GET "/catalog/products/$PRODUCT" | jq -c .stock
```

## 6. Pay

`make pay` plays the bank and sends the API a signed message:

```sh
PAYMENT=$(call buyer POST /payments "{\"order_id\":\"$ORDER\"}" -H "Idempotency-Key: $(uuidgen)" | jq -r .id)
make pay PAYMENT="$PAYMENT" AMOUNT=300000
call buyer GET "/orders/$ORDER" | jq -c '{status, total}'
```

The order is `confirmed`.

## 7. Ship and receive

```sh
for status in packing shipping delivered; do
  call seller PUT "/shop-orders/$ORDER/status" "{\"status\":\"$status\"}" | jq -c '{status}'
done
call buyer POST "/orders/$ORDER/receipt" | jq -c '{status}'
```

The order is `completed`, which lets the buyer review it, and pays the seller.

## 8. Review and reply

```sh
REVIEW=$(call buyer PUT "/engagement/reviews/$PRODUCT" '{"rating":5,"text":"Đẹp và bền"}' | jq -r .id)
call seller PUT "/engagement/seller/reviews/$REVIEW/reply" '{"text":"Cảm ơn bạn!"}' > /dev/null
curl -sS "$API/engagement/public/products/$PRODUCT/reviews" | jq '{average_rating, reviews: [.reviews[] | {author_name, rating, text, reply: .reply.text}]}'
```

## 9. Get the money

A cleanup credits the seller within about 30 seconds of the receipt:

```sh
until [ "$(call seller GET /wallet | jq .balance)" -gt 0 ]; do sleep 2; done
call seller GET /wallet/entries | jq -c '.entries[] | {kind, amount}'
call seller GET /wallet | jq -c
```

The seller has 285,000 of the 300,000 VND. The platform keeps 5%.

## Clean up

Stop the API with Ctrl+C. `make down` keeps the data. To delete **all local Vexora data** and start again:

```sh
docker compose --env-file .env -f deployments/docker-compose.yml down --volumes
rm -f admin.txt seller.txt buyer.txt
```

To run the walkthrough again without that, use other emails, a new slug, and a new category.
