# core/gateway-policy

## Permissions

- Only: `pure`

## Interface

### `charge(orderId: bytes, cents: int) -> bool`

- Given `cents > 0`
- When `len(orderId) == 0`, returns `result == false`
