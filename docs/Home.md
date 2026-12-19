# Portafilter Documentation

Portafilter `v0.4.0` checks TypeScript (`*.ts`) and checked JavaScript (`*.js`)
ES modules against adjacent [VerifiedMark](https://verifiedmark.westness.cc/)
Markdown specs (`*.ts.v.md`, `*.js.v.md`). It implements the frozen
[`verifiedmark-ts/0.2`](https://github.com/bradwestness/verifiedmark/blob/v0.3.0/profiles/typescript.md)
profile from VerifiedMark `v0.3.0` on frozen VerifiedMark Core 0.3. Deno checks module
types and runs deterministic scenarios and examples; Z3 proves supported
contracts.

- **Package:** [`@bradwestness/portafilter` on JSR](https://jsr.io/@bradwestness/portafilter)
- **Releases:** [GitHub Releases (`v0.4.0`)](https://github.com/bradwestness/portafilter/releases)
- **Project site:** [portafilter.westness.cc](https://portafilter.westness.cc/)
- **Upstream profile:** [Frozen `verifiedmark-ts/0.2`](https://github.com/bradwestness/verifiedmark/blob/main/profiles/typescript.md)

## Quick start from JSR

Install Deno 2.9 and put Z3 on your `PATH`, then run Portafilter directly from
JSR without cloning:

```sh
deno run -A jsr:@bradwestness/portafilter@0.4.0/cli verify ./src
```

Or install the global CLI from JSR:

```sh
deno install --global --name portafilter \
  --allow-read --allow-write --allow-run=deno,z3 \
  jsr:@bradwestness/portafilter/cli
portafilter verify ./src --json
```

To call `verify(paths)` programmatically from a Deno project:

```sh
deno add jsr:@bradwestness/portafilter
```

## Verify the repository examples

To run the bundled examples from a local checkout:

```sh
git clone https://github.com/bradwestness/portafilter.git
cd portafilter
deno task verify examples/retry
```

The [retry spec](https://github.com/bradwestness/portafilter/blob/main/examples/retry/retry.ts.v.md)
pairs with an ordinary named TypeScript export. For a larger example, see the
[Hacker News reader](https://github.com/bradwestness/portafilter/tree/main/examples/hacker-news),
which verifies decisions at the HTTP, JSON, and refresh boundaries. Run
`deno task hn` to open the reader with deterministic sample data.

## Reference

- [TypeScript profile (`verifiedmark-ts/0.2`)](typescript-profile) covers
  supported types, portable and mixed-width `BigInt`, bounded integer array, and
  `Uint8Array` proofs, immutable and mutable (`mut T`) record invariants with
  `old(...)` reasoning, optional deterministic `Steps`/`Operations` budgets,
  capabilities, Mermaid state machines and sequences, virtual host scenarios,
  and `.wasm` federation receipts.
- [VerifiedMark Core 0.3 conformance](core-conformance) lists the checks
  Portafilter `v0.4.0` implements against frozen VerifiedMark `v0.3.0` and the
  remaining execution gaps.
- [Site publishing](publishing-site) covers the GitHub Pages workflow.

The wiki is published from the repository's
[`docs/` directory](https://github.com/bradwestness/portafilter/tree/main/docs).
Submit edits there so they are included in the next sync.
