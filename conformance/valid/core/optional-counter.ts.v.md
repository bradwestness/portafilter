# core/optional-counter

## Permissions

- Only: `alloc`

## Invariants

- `Counter`: `1 <= count <= 100`

## Behavior

### `tryCounter(count: i64) -> Option<Counter>`

- When `count < 1 or count > 100`, returns `result is None`
- When `1 <= count <= 100`, returns `result is Some and unwrap(result).count == count`

| count | returns                      |
| ----- | ---------------------------- |
| 0     | None                         |
| 100   | Some(Counter { count: 100 }) |
