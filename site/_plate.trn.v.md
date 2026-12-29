# portafilter_site

Pure-Terrane Slipform + Tarmac static site generator for **`portafilter.westness.cc`**.
Renders `index.html` and `sitemap.xml` from compile-time verified Tarmac templates
(`views/*.trn.{html,xml}`), emits `terrane.boot.mjs` from `ext/browser/bridge::boot_module_js()`,
and copies static assets (`styles.css`, `CNAME`, `robots.txt`, and `assets/*`) into the output
directory.

## Permissions

- Only: `alloc, io, fs, dom`

## Dependencies

- `std` (allow: `alloc, io, fs`)
- `ext/browser` (allow: `alloc, dom`)

## Entrypoint

- `main`

## Limits

- Wasm size: <= 512 KB
- Memory: <= 16 MB
- Fuel: <= 200,000,000
- Overflow: checked
