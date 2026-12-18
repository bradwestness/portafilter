# Core/Counter

Bounded monotonic counter demonstrating constants, structural invariants, pre-state framing, and fuzz properties.

## Permissions
- Only: `pure`

## Constants
- `MAX_COUNT = 1000`

## Invariants
- `Counter`: `0 <= value <= MAX_COUNT`

## Limits
- Overflow: checked

## Behavior

### `increment(c: Counter, delta: int) -> Counter`

Increments `c.value` by `delta`, clamping at `MAX_COUNT`.

- Given `delta >= 0`
- Returns `result.value >= c.value`
- When `c.value + delta <= MAX_COUNT`, returns `result.value == c.value + delta`

| c | delta | returns |
| --- | --- | --- |
| Counter { value: 10 } | 5 | Counter { value: 15 } |
| Counter { value: 995 } | 20 | Counter { value: 1000 } |

#### Fuzz (25 runs, `v`: int(0..=1000), `d`: int(0..=50))
- `increment(Counter { value: v }, d).value >= v`
