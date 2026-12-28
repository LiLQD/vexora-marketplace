# Cart

The cart module has one feature in v1. See [ADR 021](adr/021-cart.md) for the decisions and [OpenAPI](openapi.yaml) for the contract.

## Try it

Run `make migrate`. Publish a [product](products.md) with some [stock](stock.md), and log in as any user, keeping `cookies.txt`.

```sh
curl -i -b cookies.txt -X PUT http://localhost:8080/api/v1/cart/items/PRODUCT_ID \
  -H 'Content-Type: application/json' --data '{"quantity":2}'

curl -i -b cookies.txt http://localhost:8080/api/v1/cart

curl -i -b cookies.txt -X DELETE http://localhost:8080/api/v1/cart/items/PRODUCT_ID
```

## Behavior

- `PUT` sets the final quantity, from 1 to 99, and returns the whole cart. Sending it twice changes nothing more.
- The product must be in the [public catalog](public-catalog.md) (404 `product_not_found`) and have enough stock (409 `not_enough_stock`).
- A cart holds at most 100 different products: 409 `cart_full`.
- Items are grouped by shop, in the order they were added. Names and prices are always the current ones.
- Each item has a status. Only `available` items count in the subtotals and the total:

| Status | Meaning |
| --- | --- |
| `available` | The shop has enough |
| `not_enough_stock` | The shop has fewer than the quantity in the cart |
| `unavailable` | The public can no longer see the product. It is in `unavailable_items`, with the name the buyer last saw and no price |

- Nothing leaves the cart by itself. An item that becomes available again counts again.
- Removing something that is not in the cart succeeds.
- The cart reserves nothing. Only an order holds stock.
- Limits per process and address: 60 changes and 60 removals per minute.

## Known limits

- There is no cart without a login.
- When two tabs set the same product, the last one wins.
- Trying different quantities can reveal how many a shop has, up to 99.
- The answer does not say how many are left when there are not enough.
- Sellers can put their own products in their cart. `order` decides whether they may buy them.

## For the order module

- The cart exports nothing yet. `order` will need to read a cart and to remove what was ordered.
- Catalog's `ProductOffers` returns the current price, stock, and shop of many products.
- A price can change between viewing the cart and ordering, so the buyer should confirm the total they saw.
