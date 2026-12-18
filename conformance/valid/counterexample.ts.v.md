# counterexample

Exercise the declared failure gate against a deliberately wrong implementation.

## Permissions

- Only: `pure`

## Expect Failure

- Stage: `proof`
- Contains: `violates the contract`

## Behavior

### `counterexample(value: number) -> boolean`

- When `value == 503`, returns `result == true`
