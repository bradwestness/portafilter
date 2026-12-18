# core/protected-first

## Permissions

- Only: `pure`

## Imports

- `bytes` from `bytes.ts.v.md`

## Behavior

### `firstOrZero(data: bytes) -> i64`

- When `len(data) == 0`, returns `result == 0`
- When `len(data) > 0`, returns `result == load_u8(data, 0)`

| data        | returns |
| ----------- | ------- |
| b""         | 0       |
| b"\xff\x00" | 255     |

#### Case: a fenced heading is data

- `data`:

```text
#### text
```

- `returns`: `35`

#### Case: a file preserves its first raw byte

- `data`: `@file("bytes-input.bin")`
- `returns`: `255`
