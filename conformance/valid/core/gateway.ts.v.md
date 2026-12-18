# core/gateway

## Permissions

- Only: `pure`

## Implements

- `core/gateway-policy`

## Behavior

### `charge(orderId: bytes, cents: i64) -> bool`

- Returns `result == (len(orderId) > 0 and cents > 0)`

| orderId | cents | returns |
| ------- | ----- | ------- |
| b""     | 10    | false   |
| b"ord1" | 10    | true    |
