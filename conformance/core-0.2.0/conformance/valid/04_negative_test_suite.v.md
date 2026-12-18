# Orders/RejectUnbalanced

Negative verification test asserting that a defective implementation fails at the SMT proof stage.

## Permissions
- Only: `pure`

## Expect Failure
- Stage: `proof`
- Contains: `can_refund`

## Tests

### `test_negative_proof_target() -> bool`

Calls `can_refund` with an intentionally broken postcondition.
