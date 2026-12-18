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

## Sequence: compare the caller with its linked policy

- Seed: 3

```mermaid
sequenceDiagram
    participant Client
    participant Gate as gate
    participant Policy as policy
    Client->>Gate: gate(503, true)
    Gate-->>Client: "retry"
    Client->>Policy: policy(503, false)
    Policy-->>Client: "stop"
```
