# core/machine-result

## Permissions

- Only: `alloc`

## Behavior

### `transition(state: State, event: Event) -> Transition`

#### State Machine

- Accepted: `Applied`
- Rejected: `Rejected`

```mermaid
stateDiagram-v2
    [*] --> Open
    Open --> Closed : Close
    Closed --> [*]
```
