# gate

## Permissions

- Only: `pure`

## Topology

```mermaid
flowchart LR
  gate -->|pure| policy
```

## Behavior

### `gate(code: number, enabled: boolean) -> string`

- When `code == 503 and enabled == true`, returns `result == "retry"`
- When `code != 503 or enabled == false`, returns `result == "stop"`
