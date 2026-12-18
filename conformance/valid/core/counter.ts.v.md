# core/counter

## Permissions

- Only: `alloc`

## Constants

- `MAX_COUNT = 1000`

## Limits

- Overflow: checked

## Invariants

- `Counter`: `0 <= value <= MAX_COUNT`

## Behavior

### `increment(counter: Counter, delta: i64) -> Counter`

- Given `delta >= 0`
- Returns `result.value >= counter.value`
- When `delta <= MAX_COUNT - counter.value`, returns `result.value == counter.value + delta`

| counter                | delta | returns                 |
| ---------------------- | ----- | ----------------------- |
| Counter { value: 10 }  | 5     | Counter { value: 15 }   |
| Counter { value: 995 } | 20    | Counter { value: 1000 } |
