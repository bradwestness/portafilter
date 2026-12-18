# core/string-rules

## Permissions

- Only: `pure`

## Behavior

### `isPrintableSegment(value: string) -> bool`

- Returns `result == (not is_empty(value) and is_ascii_printable(value))`
- Returns `has_control_chars(value) implies result == false`

| value    | returns |
| -------- | ------- |
| "abc"    | true    |
| " "      | true    |
| ""       | false   |
| "a\n"    | false   |
| "\u007F" | false   |
| "☕"     | false   |
| "\uD800" | false   |

### `matches(value: string) -> bool`

- Returns `result == (starts_with(value, "a") and contains(value, "-") and ends_with(value, "z"))`

| value | returns |
| ----- | ------- |
| "a-z" | true    |
| "az"  | false   |

### `hasPair(value: string) -> bool`

- Returns `result == (len(value) == 2)`

| value          | returns |
| -------------- | ------- |
| "\uD83D\uDE00" | true    |
| "\uD800"       | false   |
