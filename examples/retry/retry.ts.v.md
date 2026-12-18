# retry

Choose whether a response merits a retry based on its status code.

## Permissions

- Only: `alloc`

## Behavior

### `retryDecision(status: number) -> RetryDecision`

- When `status == 429`, returns `result.kind == "retry" and result.reason == "rate-limit"`
- When `status == 503`, returns `result.kind == "retry" and result.reason == "unavailable"`
- When `status != 429 and status != 503`, returns `result.kind == "stop"`

| status | returns                                  |
| ------ | ---------------------------------------- |
| 429    | { kind: "retry", reason: "rate-limit" }  |
| 503    | { kind: "retry", reason: "unavailable" } |
| 404    | { kind: "stop" }                         |
