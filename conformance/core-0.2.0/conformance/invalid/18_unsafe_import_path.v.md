# bad/unsafe_import

Absolute paths are forbidden in `## Imports`.

## Permissions
- Only: `pure`

## Imports
- `evil` from `/etc/passwd`

## Behavior

### `noop() -> bool`
- Returns `result == true`
