# core/order

## Permissions

- Only: `pure`

## Behavior

### `step(state: State, event: Event) -> Decision`

#### State Machine

- Terminal check: `isTerminal`
- Rejected: `Rejected`

```mermaid
stateDiagram-v2
    [*] --> Open
    Open --> Closed : Close
    Closed --> [*]
```

### `isTerminal(state: State) -> bool`

- When `state == "Open"`, returns `result == false`
- When `state == "Closed"`, returns `result == true`

## Sequence: closing an order

- Seed: 17

```mermaid
sequenceDiagram
    participant Client
    participant Orders
    Client->>Orders: step("Open", "Close")
    Orders-->>Client: "Closed"
    Client->>Orders: isTerminal("Closed")
    Orders-->>Client: true
    Note right of Orders: stdout ""
    Client->>Orders: step("Closed", "Close")
    Orders-->>Client: "Rejected"
```
