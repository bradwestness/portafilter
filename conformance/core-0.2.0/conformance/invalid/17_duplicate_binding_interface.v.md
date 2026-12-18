# bad/duplicate_binding

`## Bindings` is single-winner per interface; duplicate LHS targets MUST fail.

## Bindings
- `payments/gateway` = `payments/stripe`
- `payments/gateway` = `payments/stub`
