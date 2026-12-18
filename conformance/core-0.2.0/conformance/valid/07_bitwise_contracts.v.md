# Core/BitMath

Pure bitwise helper contracts exercising VerifiedMark Core v0.2 shift (`<<`, `>>`) and bitwise (`&`, `^`, `|`) contract operators.

## Permissions
- Only: `pure`

## Limits
- Overflow: checked

## Behavior

### `pow2_shift(v: int) -> int`

Returns the exact shift `k` (`1 <= k <= 62`) when `v == (1 << k)` is a positive power of two greater than `1`, or `-1` otherwise.

- Returns `result == -1 or (1 <= result <= 62 and (1 << result) == v)`

| v | returns |
| --- | --- |
| 0 | -1 |
| 1 | -1 |
| 2 | 1 |
| 3 | -1 |
| 16 | 4 |
| 1024 | 10 |

#### Fuzz (30 runs, `v`: int(0..=4096))
- `pow2_shift(v) == -1 or (1 <= pow2_shift(v) <= 62 and (1 << pow2_shift(v)) == v)`

### `align_down_pow2(n: int, mask: int) -> int`

Masks `n` down to a boundary using bitwise AND (`&`), OR (`|`), and XOR (`^`) identities.

- Given `n >= 0 and mask >= 0`
- Returns `result == (n & mask)`
- Returns `(result & mask) == result`

| n | mask | returns |
| --- | --- | --- |
| 29 | 24 | 24 |
| 15 | 12 | 12 |
