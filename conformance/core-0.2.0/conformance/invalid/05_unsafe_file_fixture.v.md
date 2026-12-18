# Invalid/UnsafeFixture

## Permissions
- Only: `pure`

## Behavior

### `echo(src: bytes) -> bytes`

#### Case: path traversal
- `src`: `@file("../secret.txt")`
- `returns`: `""`
