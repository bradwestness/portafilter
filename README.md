# Portafilter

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

## First supported slice

See the [retry policy](examples/retry/retry.ts.v.md) and its
[ES module](examples/retry/retry.ts). A spec binds to one named function export
with one `number` parameter and an explicit return type. The function can use
early `if`/`return` branches and a final `return`. Outcomes can be strings,
booleans, or plain records with string and boolean fields. Record construction
requires `alloc`. The example runner executes the checked source snapshot with
Deno's default host permissions.

Contracts support `Given`, `When`, and `Returns`. Input comparisons use finite
number literals and strict JavaScript equality. The proof groups numbers into
one class per compared literal and one class for every remaining number,
including NaN and infinity. This is exact for the supported comparisons. A
failed proof reports a concrete input, and example tables compare actual
primitive or record values.

The [fetch client](examples/retry/request.ts) calls the verified policy from ordinary async code.
Its [Deno test](examples/retry/request.test.ts) drives a 503 response followed by a successful retry.

This is an experimental subset of VerifiedMark, with reports in the
[VerifiedMark report schema](https://verifiedmark.westness.cc/schemas/verify-report.v0.2.schema.json).
Unsupported syntax fails verification. See the [roadmap](ROADMAP.md) for checked
JavaScript, imports, and deterministic effect scenarios.
