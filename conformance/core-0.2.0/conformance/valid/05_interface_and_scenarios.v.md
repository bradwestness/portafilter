# payments/gateway

Abstract payment gateway interface contract for VerifiedMark Core conformance.

## Permissions
- Only: `alloc`

## Interface

### `charge_order(order_id: bytes, cents: int) -> bool`

Charges `cents` for `order_id`, returning `false` on empty order IDs.

- Given `cents > 0`
- When `len(order_id) == 0`, returns `result == false`
