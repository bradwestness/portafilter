# core/checkout

## Permissions

- Only: `pure`

## Imports

- `policy` from `discount-policy.ts.v.md` (allow: `pure`)

## Bindings

- `core/discount-policy` = `core/discount`

## Behavior

### `quote(eligible: bool) -> bool`

- When `eligible == false`, returns `result == false`

| eligible | returns |
| -------- | ------- |
| false    | false   |
| true     | true    |
