# commerce/discounts

Demonstrates many-to-many `## Implements` conformance and cross-profile `## Imports` federation.

## Permissions
- Only: `pure`

## Implements
- `CappedFlatDiscount` : `commerce/discount_policy`
- `PercentDiscount` : `commerce/discount_policy`

## Imports
- `pricing` from `../rust-core/src/pricing.rs.v.md`
- `../wasm-codec/codec.wasm.v.md` (allow: `pure`)

## Behavior

### `apply(cents: int) -> int`

- Given `cents >= 0`
- Returns `0 <= result <= cents`

| cents | returns |
| --- | --- |
| 1000 | 900 |
