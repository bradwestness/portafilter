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

To install the development checkout as a local command:

```sh
deno install --global --name portafilter --allow-read --allow-write --allow-run=deno,z3 ./cli.ts
portafilter verify examples
```

The root module also exports `verify(paths)` for callers running in Deno.
`@bradwestness/portafilter` is the intended package name.

## Hacker News case study

Run `deno task hn` to open the reader with deterministic sample data at [localhost:8000](http://127.0.0.1:8000/), or `deno task hn:live` for the live feed. See the [case study](examples/hacker-news/README.md) for the verified HTTP decisions, the JSON boundary, and how the reader handles refreshes.

## Verification

Pair an ordinary `*.ts` or checked `*.js` module with its adjacent `*.ts.v.md`
or `*.js.v.md` spec. Portafilter checks required scalar signatures, literal
comparisons, named calls in a closed sibling graph, plain records, and concrete
examples. It can also check an exhaustive Mermaid reducer and run deterministic
HTTP and clock scenarios. See the [draft TypeScript profile](docs/typescript-profile.md)
for the supported forms and the [retry example](examples/retry/retry.ts.v.md) for
a minimal spec.

```sh
deno task spec:check conformance/core-0.2.0/conformance/valid
deno task verify src examples conformance/valid
deno task package:check
```

The [Core 0.2.0 conformance matrix](docs/core-conformance.md) records which
gates run today. Verification reports conform to
[`verifiedmark-report/0.2`](https://verifiedmark.westness.cc/schemas/verify-report.v0.2.schema.json)
and identify the execution profile as partial.

The package check validates a Deno install from the checkout and an offline npm
tarball install. The npm executable uses Deno and Z3 on `PATH`. Run
`deno task package:check --registries VERSION` to test a specific version after
it is published to both registries.
