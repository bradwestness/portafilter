# Bad/RemovedOverflowAlias

`bv32` / `bv64` / `wrapping` / `int` were removed in v0.2; use `checked`, `unbounded`, or `bv`.

## Limits
- Overflow: bv32

## Behavior

### `mask(x: i32) -> i32`
- Returns `result == (x & 0xFF)`
