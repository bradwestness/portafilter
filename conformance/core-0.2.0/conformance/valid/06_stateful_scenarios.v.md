# Orders/Service

Stateful order payment service exercising Core multi-step `#### Scenario:` fixtures,
single-quoted JSON string literals, and outbound virtual HTTP request assertions.

## Permissions
- Only: `alloc, db, http`

## Behavior

### `pay_order(id: bytes) -> bytes`

Marks an unpaid order as paid after charging the payment gateway.

- Given `len(id) <= 64`
- Returns `len(result) >= 2`

#### Scenario: paying an existing unpaid order marks it paid and rejects double-pay
- Given `db["order:ord1"] = '{"id":"ord1","cents":2500,"paid":false}'`
- Given `http POST "https://pay.test/charge" -> 200 '{"ok":true}'`
- When `pay_order("ord1")`
- Then `returns contains '"paid":true'`
- Then `db["order:ord1"] == '{"id":"ord1","cents":2500,"paid":true}'`
- Then `http POST "https://pay.test/charge" was called`
- When `pay_order("ord1")`
- Then `returns contains "already paid"`
