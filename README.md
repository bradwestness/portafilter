[![Portafilter Logo](https://raw.githubusercontent.com/bradwestness/portafilter/main/assets/icon.png)](https://portafilter.westness.cc/)

# Portafilter

[Project site](https://portafilter.westness.cc/) ·
[Documentation wiki](https://github.com/bradwestness/portafilter/wiki)

Portafilter checks TypeScript modules against adjacent VerifiedMark Markdown
specs. It uses Deno's TypeScript syntax tree to check the implementation, Z3 to
prove contracts, and a separate Deno process to run the spec's examples. The
application has zero runtime dependencies on Portafilter.

## Try it

Requires Deno 2.9 and Z3 on `PATH`. Run these commands from the repository root.

```sh
deno task verify examples
deno task verify examples/retry/retry.ts.v.md --json
deno task ci
```

To install the CLI from JSR:

```sh
deno install --global --name portafilter --allow-read --allow-write --allow-run=deno,z3 jsr:@bradwestness/portafilter/cli
```

To install the development checkout as a local command:

```sh
deno install --global --name portafilter --allow-read --allow-write --allow-run=deno,z3 ./cli.ts
portafilter verify examples
```

The root module also exports `verify(paths)` for callers running in Deno.
Use `deno add jsr:@bradwestness/portafilter` to add it to a Deno project.

## Hacker News case study

Run `deno task hn` to open the reader with deterministic sample data at [localhost:8000](http://127.0.0.1:8000/), or `deno task hn:live` for the live feed. See the [case study](examples/hacker-news/README.md) for the verified HTTP decisions, the JSON boundary, and how the reader handles refreshes.

## Verification

Pair an ordinary `*.ts` or checked `*.js` module with its adjacent `*.ts.v.md`
or `*.js.v.md` spec. Portafilter proves contracts for named exports, including
exact portable and mixed-width integers, byte sequences, bounded integer arrays,
and immutable or mutable (`mut T`) record invariants with `old(...)` pre-state
reasoning. It checks closed call graphs, interface refinements, and optional
deterministic resource budgets, executes examples and `buf(...)` fuzz
properties, and verifies Mermaid reducers and sequences.
Virtual host checks cover HTTP, clock, database, filesystem, stdout, and
seeded randomness. Verified foreign links accept trusted receipts (SHA-256 or BLAKE3) that bind
WebAssembly artifacts to their portable contracts. See the
[TypeScript profile (`verifiedmark-ts/0.4`)](docs/typescript-profile.md) for the supported forms,
the [retry example](examples/retry/retry.ts.v.md) for a minimal spec, and
the [Core execution fixtures](conformance/valid/core/) for worked examples.

```sh
deno task spec:check conformance/core-0.2.0/conformance/valid
deno task verify src examples conformance/valid
deno task package:check
```

The [Core conformance matrix](docs/core-conformance.md) records which
gates Portafilter runs against VerifiedMark Core `0.5` (`verifiedmark-core/0.5`,
`verifiedmark-ast/0.5`, and `verifiedmark-ts/0.4`). Verification reports conform to
[`verifiedmark-report/0.5`](https://verifiedmark.westness.cc/schemas/verify-report.v0.5.schema.json)
with per-subject `evidence[]`, `summary.stub_checks`, and `summary.unchecked_exports`, and identify the execution profile as partial.

The package check validates a Deno install from the checkout and an offline npm
tarball install. Use `deno task package:check --jsr VERSION` to verify a release
installed from JSR. Use `--registries VERSION` when the same version is
available from both JSR and npm.
