# portafilter_site/main

Static site generator entrypoint for `portafilter.westness.cc`.
Renders `views/index.trn.html` -> `<out>/index.html` and `views/sitemap.trn.xml` ->
`<out>/sitemap.xml`, emits `<out>/terrane.boot.mjs` from `ext/browser/bridge::boot_module_js()`,
and copies `site/styles.css`, `site/CNAME`, `site/robots.txt`, and all files under `site/assets/`
into `<out>`.

## Permissions

- Only: `alloc, io, fs`

## Dependencies

- `std` (allow: `alloc, io, fs`)
- `ext/browser` (allow: `alloc`)

## Limits

- Wasm size: <= 512 KB
- Memory: <= 16 MB
- Fuel: <= 200,000,000
- Overflow: checked

## Behavior

### `main(args: string) -> int`

Builds the static site into relative output directory `args` (defaulting to `"site-dist"` when
empty). Returns `0` on success or `1` if any required write or asset copy fails.

- Returns `result == 0 or result == 1`
