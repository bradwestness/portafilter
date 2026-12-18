# security/path_rules

Demonstrates v0.2 Core string character-class predicates, `is_empty`, and guarded `implies` postconditions.

## Permissions
- Only: `pure`

## Behavior

### `is_safe_segment(s: string) -> bool`

Returns `true` when `s` is a non-empty printable ASCII segment with no control characters.

- Returns `result == (not is_empty(s) and is_ascii_printable(s) and not has_control_chars(s))`

| s | returns |
| --- | --- |
| "alpha-1" | true |
| "" | false |
| "bad\nline" | false |

### `parse_tag(raw: string) -> int`

Parses an alphanumeric ASCII tag into a non-negative code or `-1` on invalid input.

- Returns `(is_ascii_alphanumeric(raw) and not is_empty(raw)) implies result >= 0`
