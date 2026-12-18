# core/refund

## Permissions

- Only: `pure`

## Limits

- Overflow: checked

## Behavior

### `canRefund(amount: int, captured: i64, refunded: i64) -> bool`

- Given `0 <= refunded <= captured`
- Returns `result == (amount > 0 and amount <= captured - refunded)`

| amount           | captured         | refunded | returns |
| ---------------- | ---------------- | -------- | ------- |
| 500              | 1000             | 0        | true    |
| 0                | 2500             | 0        | false   |
| 9007199254740993 | 9007199254740992 | 0        | false   |

### `remainder(value: i64) -> i64`

- Returns `result == value % 3`

| value | returns |
| ----- | ------- |
| -5    | -2      |
| 5     | 2       |
