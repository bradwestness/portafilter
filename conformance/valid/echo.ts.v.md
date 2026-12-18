# echo

## Permissions

- Only: `pure`

## Behavior

### `echo(text: string) -> string`

- When `text == "guide"`, returns `result == "guide"`

#### Case: compare literal text against a local fixture

- `text`:

```text
Welcome to Portafilter.

The example preserves the blank line.
```

- `returns`: `@file("echo-input.txt")`
