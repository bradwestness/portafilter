# Invalid/UnsafeTableFixture

## Permissions
- Only: `pure`

## Behavior

### `echo(src: bytes) -> bytes`

| src | returns |
| --- | --- |
| `@file("../secret.txt")` | "ok" |
