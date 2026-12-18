# policy

## Permissions

- Only: `pure`

## Behavior

### `policy(code: number, enabled: boolean) -> string`

- When `code == 503 and enabled == true`, returns `result == "retry"`
- When `code != 503 or enabled == false`, returns `result == "stop"`

| code | enabled | returns |
| ---- | ------- | ------- |
| 503  | true    | "retry" |
| 503  | false   | "stop"  |
