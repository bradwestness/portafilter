# hacker-news/feed-phase

Decide the next feed phase after the request coordinator accepts an event.

## Permissions

- Only: `pure`

## Behavior

### `feedPhase(phase: Phase, event: Event) -> Transition`

- When `event == "refresh"`, returns `result == "loading"`
- When `phase == "loading" and event == "loaded"`, returns `result == "ready"`
- When `phase == "loading" and event == "failed"`, returns `result == "error"`
- When `phase != "loading" and event != "refresh"`, returns `result == "rejected"`

#### State Machine

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> loading : refresh
  loading --> loading : refresh
  loading --> ready : loaded
  loading --> error : failed
  ready --> loading : refresh
  error --> loading : refresh
```
