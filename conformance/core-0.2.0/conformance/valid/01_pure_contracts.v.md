# Orders/RefundRules

Determines whether an order refund is permitted within captured funds.

## Permissions
- Only: `pure`

## Limits
- Overflow: checked

## Behavior

### `can_refund(amount_cents: int, captured_cents: int, refunded_cents: int) -> bool`

Returns `true` if and only if `amount_cents` is positive and fits within the remaining balance.

- Param `amount_cents`: Requested refund amount in minor currency units.

- Given `0 <= refunded_cents <= captured_cents`
- When `amount_cents <= 0`, returns `result == false`
- Returns `result == (amount_cents > 0 and amount_cents <= captured_cents - refunded_cents)`

| amount_cents | captured_cents | refunded_cents | returns |
| --- | --- | --- | --- |
| 500 | 1000 | 0 | true |
| 1500 | 1000 | 0 | false |
| 0 | 1000 | 0 | false |
