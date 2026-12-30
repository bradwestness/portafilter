# portafilter_site

Pure-Terrane Slipform + Tarmac static site generator for **`portafilter.westness.cc`**.
Renders `index.html` and `sitemap.xml` from compile-time verified Tarmac templates
(`views/*.trn.{html,xml}`), emits `terrane.boot.mjs` from `ext/browser/bridge::boot_module_js()`,
and copies static assets (`styles.css`, `CNAME`, `robots.txt`, and `assets/*`) into the output
directory.

## Permissions

- Only: `alloc, async, clock, fs, io, net, rng, dom`

## Dependencies

- `std` (allow: `alloc, async, clock, fs, io, net, rng`)
- `ext/browser` (allow: `alloc, dom`)
- `ext/slipform` (allow: `alloc, async, clock, fs, io, net, rng`)

## Entrypoint

- `main`

## Limits

- Wasm size: <= 768 KB
- Memory: <= 16 MB
- Fuel: <= 200,000,000
- Overflow: checked
