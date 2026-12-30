# portafilter_site/main

Static site generator entrypoint for `portafilter.westness.cc`.
Renders `views/index.trn.html` -> `<out>/index.html` and `views/sitemap.trn.xml` ->
`<out>/sitemap.xml`, audits internal links and `#anchor` fragments via
`ext/slipform/site_index::ssg_check_links`, emits `<out>/terrane.boot.mjs` from
`ext/browser/bridge::boot_module_js()`, copies `site/styles.css`, `site/CNAME`, `site/robots.txt`,
and all files under `site/assets/` into `<out>`, and supports `--serve` (with optional
`--port <N>`, default `8080`) zero-Node live-reload preview via `ext/slipform/serve::slipform_serve`.

## Permissions

- Only: `alloc, async, clock, fs, io, net, rng`

## Dependencies

- `std` (allow: `alloc, async, clock, fs, io, net, rng`)
- `ext/browser` (allow: `alloc`)
- `ext/slipform` (allow: `alloc, async, clock, fs, io, net, rng`)

## Limits

- Wasm size: <= 768 KB
- Memory: <= 16 MB
- Fuel: <= 200,000,000
- Overflow: checked

## Behavior

### `main(args: string) -> int`

Builds the static site into `--out <dir>` or a positional output directory argument (defaulting to
`"site-dist"` when omitted), verifies internal links and `#anchor` targets, and optionally launches
Slipform's live-reload preview server on `127.0.0.1:<port>` when `--serve` is passed. Returns `0`
on success or `1` if any link check, required write, asset copy, or server bind fails.

- Returns `result == 0 or result == 1`
