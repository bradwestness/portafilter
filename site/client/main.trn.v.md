# portafilter_site_client/main

Browser WebAssembly controller for `portafilter.westness.cc` (`Only: alloc, dom`), replacing the
inline copy-button script with a Z3-verified `.wasm` module mounted by `terrane.boot.mjs`.

## Permissions

- Only: `alloc, dom`

## Dependencies

- `std/core` (allow: `pure`)
- `std/alloc` (allow: `alloc`)
- `ext/browser` (allow: `alloc, dom`)

## Limits

- Wasm size: <= 64 KB
- Memory: <= 2 MB
- Fuel: <= 2,000,000
- Overflow: checked

## Behavior

### `is_copy_ok(status: bytes) -> bool`

Returns `true` if and only if the clipboard callback reported `"ok"`.

- Returns `result == true or result == false`

| status | returns |
| ------ | ------- |
| "ok"   | true    |
| "err"  | false   |
| ""     | false   |

### `mount() -> unit`

Wires `#copy-install` to copy `#install-cmd` text to the clipboard via `ext/browser/device` and
briefly toggle the `copied` CSS class for 1600 ms on success.

- Unchecked: `browser DOM event listener, clipboard, and timer host FFI`
