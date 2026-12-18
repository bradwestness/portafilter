# hidden-transition

## Permissions

- Only: `pure`

## Behavior

### `step(state: State, event: Event) -> Next`

- When `state == "idle"`, returns `result == "ready"`

#### State Machine

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> ready : start
```
