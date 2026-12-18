# core/bytes

## Permissions

- Only: `pure`

## Behavior

### `first(data: bytes) -> i64`

- Given `len(data) > 0`
- Returns `result == load_u8(data, 0)`

| data        | returns |
| ----------- | ------- |
| b"\x00\xff" | 0       |
| b"\xff"     | 255     |

### `count(data: bytes) -> i64`

- Returns `result == len(data)`

| data        | returns |
| ----------- | ------- |
| b""         | 0       |
| b"\x00\xff" | 2       |

### `echoBytes(data: bytes) -> bytes`

- Returns `result == data`
- Returns `forall(i, 0, len(data), load_u8(result, i) == load_u8(data, i))`

| data                       | returns     |
| -------------------------- | ----------- |
| b"\xff\x00"                | b"\xff\x00" |
| `@file("bytes-input.bin")` | b"\xff\x00" |

#### Fuzz (6 runs, `sample`: bytes(0..=32))

- `echoBytes(sample) == sample`
