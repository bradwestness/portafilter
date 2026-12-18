# core/bit-mask

## Permissions

- Only: `pure`

## Limits

- Overflow: bv

## Behavior

### `next(value: i32) -> i32`

- Returns `result == value + 1`

| value      | returns     |
| ---------- | ----------- |
| 0          | 1           |
| 2147483647 | -2147483648 |

### `mask(value: i32, keep: i32) -> i32`

- Returns `result == (value & keep)`
- Returns `(result & keep) == result`

| value | keep | returns |
| ----- | ---- | ------- |
| -1    | 5    | 5       |

#### Fuzz (8 runs, `x`: int(-2147483648..=2147483647), `m`: int(-2147483648..=2147483647))

- `(mask(x, m) & m) == mask(x, m)`
