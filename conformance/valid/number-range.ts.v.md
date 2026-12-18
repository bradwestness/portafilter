# number-range

## Permissions

- Only: `pure`

## Behavior

### `numberRange(value: number) -> boolean`

- When `value >= 0 and value < 1`, returns `result == true`
- When `not (value >= 0 and value < 1)`, returns `result == false`

| value | returns |
| ----- | ------- |
| -1    | false   |
| 0     | true    |
| 0.5   | true    |
| 1     | false   |

#### Fuzz (12 runs, `value`: int(-2..=2))

- `(numberRange(value) == true and value >= 0 and value < 1) or (numberRange(value) == false and not (value >= 0 and value < 1))`
