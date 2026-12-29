# portafilter_site_client

Pure-Terrane, Z3-verified browser WebAssembly controller (`Only: alloc, dom`) powering client-side
interactivity on **`portafilter.westness.cc`**: one-click clipboard copy for the JSR install
command (`#copy-install` / `#install-cmd`) with temporary `.copied` confirmation feedback.

Compiled to `site.wasm` and booted via `terrane.boot.mjs` with zero hand-written UI JavaScript.

## Permissions

- Only: `alloc, dom`

## Dependencies

- `std/core` (allow: `pure`)
- `std/alloc` (allow: `alloc`)
- `ext/browser` (allow: `alloc, dom`)

## Entrypoint

- `main::mount`

## Limits

- Wasm size: <= 64 KB
- Memory: <= 2 MB
- Fuel: <= 2,000,000
- Overflow: checked
