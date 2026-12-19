# VerifiedMark 0.2 conformance

[Portafilter `v0.2.0`](https://github.com/bradwestness/portafilter/releases/tag/v0.2.0)
([JSR `@bradwestness/portafilter`](https://jsr.io/@bradwestness/portafilter))
targets [VerifiedMark Core 0.2](https://github.com/bradwestness/verifiedmark/blob/v0.2.0/SPEC.md) (`verifiedmark-core/0.2`)
with the frozen [TypeScript profile](typescript-profile) (`verifiedmark-ts/0.1`,
[upstream spec](https://github.com/bradwestness/verifiedmark/blob/v0.2.4/profiles/typescript.md))
and emits [`verifiedmark-report/0.2`](https://verifiedmark.westness.cc/schemas/verify-report.v0.2.schema.json)
reports. The frozen Core `v0.2.0` reference is pinned to
`3dcc2150369b735473c713cfd31edaed0d92d289`, and the upstream TypeScript and
checked JavaScript profile corpus is pinned to VerifiedMark `v0.2.4`
(`a025b2b819ebeb2fa2d747ce01bcbe3bc9378dea` / `a025b2b8`). Execution conformance
remains partial, as reported in `extensions.core_conformance`: general
collections, mutable records and mutation/pre-state reasoning, mixed-width
integer arithmetic, structured state/event payloads, profile resource `budget`
and optional `coverage`/`mutation` gates, and additional executable foreign
ABIs remain unimplemented and fail closed.

## What CI checks

- The structural parser accepts all 10 valid Core documents and rejects all
  23 invalid documents from the frozen corpus.
- The pinned reference validator classifies all 11 frozen report fixtures and
  validates reports from successful and deliberately failing Portafilter runs.
- The [paired execution fixtures](https://github.com/bradwestness/portafilter/tree/main/conformance/valid/core) exercise
  multiple exports, scalar interfaces and bindings, UTF-16 string proofs,
  exhaustive state machines, interaction sequences, portable scalar examples,
  virtual HTTP request and response bytes, portable integer and byte calls,
  immutable and optional record invariants, and seeded stateful host operations.
- CI runs all 8/8 [upstream TypeScript and checked JavaScript verdicts](https://github.com/bradwestness/verifiedmark/blob/a025b2b819ebeb2fa2d747ce01bcbe3bc9378dea/conformance/typescript-verdicts.json) from VerifiedMark `v0.2.4` (`a025b2b8`, frozen `verifiedmark-ts/0.1` on `verifiedmark-core/0.2`) and validates the emitted `verifiedmark-report/0.2` reports with the frozen reference. CI also runs the shared proof, examples, and counterexample checks (both default and `--wide` 64-bit integer bounds) for both TypeScript and checked JavaScript.

Run `deno task ci` for the structural and executable checks.
Run `deno task conformance:reports ../verifiedmark` with Git, Python 3, and a
neighboring VerifiedMark checkout containing the `v0.2.0` tag. The report check
runs the reference code from the pinned tag.
Pass a second checkout path containing the VerifiedMark `v0.2.4` profile fixtures to run
the 8/8 upstream profile verdicts in the same audit.

## Mandatory execution gates

| Core section | Exercised by the TypeScript profile                                                                                                                                                                                                                                 | Remaining work                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 2–5          | Strict UTF-8, portable scalar/byte/record/Option signatures in both TypeScript and checked JavaScript, constants, permission ceilings, and stable scalar-record invariants on arguments and required or optional returns.                                           | Complete grammar for general collections, mutable records and mutation invariants, and host capability extensions beyond the documented ports. |
| 6–7          | Scalar and byte contract overlays, checked BigInt arithmetic, exact-width bitwise operations, UTF-16 predicates, byte loads and bounded quantifiers, and call preconditions across acyclic graphs.                                                                  | General collections, mixed-width arithmetic, pre-state reasoning, and additional imported types.                                               |
| 8            | Scalar and binary tables, fenced byte cases, confined file fixtures, seeded integer and byte fuzzing, virtual HTTP bytes, clock, database, filesystem, stdout, and RNG. Simulations run across scalar, portable BigInt, and virtual-host modules in both TS and JS. | General structured fixtures, buffer generators, composed fuzz and simulation properties, and binary database and filesystem ports.             |
| 9            | Finite-string state machines (TS and checked JS), tagged transition results, terminal checks, closed topology, and pure scalar, portable BigInt, and effectful shared-host sequences spanning linked modules with non-empty stdout assertions.                      | Structured state and event payloads.                                                                                                           |
| 10           | Scalar and portable integer/byte interface refinement, snapshot bindings, foreign dependency topology, emitted `sha256:` report digests, trusted SHA-256 and BLAKE3 receipts across Rust/.NET/Wasm/Python/Go profiles, and exact Wasm artifact binding.             | Profile-qualified implementers, structured interface types, published interoperability conventions, and additional executable foreign ABIs.    |
| 11           | Native `bool` and `unit` test suites across scalar, BigInt, record, and effectful modules (both TS and checked JS) and stage-specific negative specimens.                                                                                                           | Negative specimens for optional completeness gates.                                                                                            |
| 12           | Canonical diagnostics with witnesses, unified Core §12 gate ordering (`parse` -> `dependencies` -> `check` -> `capabilities` -> `export` -> `proof` -> `scenario` -> `simulate`) across all pipelines, and emitted report `digests`.                                | Profile resource budget gate (`budget`) and optional `coverage` / `mutation` gates.                                                            |

A full claim requires execution evidence for the mandatory gates across Core
sections 2–12. Coverage and mutation checks are optional.

## Dogfooding

The Hacker News case study verifies an immutable record that decides whether a
refresh event can update the feed. The adapter uses the same URL-based port in
production and deterministic scenarios. The HTTP fixture checks request body
bytes and the text-decoding behavior of a malformed response. The portable
fixtures separately exercise cross-module byte preconditions, positive and
absent optional returns, and a failing simulation with the highest valid seed.
[Hacker News case study](https://github.com/bradwestness/portafilter/blob/main/examples/hacker-news/README.md)

Five issues were submitted to VerifiedMark for review.

- Bind trusted receipts to the artifacts they verify. [VerifiedMark #42](https://github.com/bradwestness/verifiedmark/issues/42)
- Clarify endpoint coverage for a one-run fuzz block. [VerifiedMark #43](https://github.com/bradwestness/verifiedmark/issues/43)
- Review the draft TypeScript profile and portable fixtures. [VerifiedMark #44](https://github.com/bradwestness/verifiedmark/issues/44)
- Define how sequence participants bind to implementation modules. [VerifiedMark #45](https://github.com/bradwestness/verifiedmark/issues/45)
- Record effective limits and the manifest inputs that set them in foreign receipts. [VerifiedMark #50](https://github.com/bradwestness/verifiedmark/issues/50)
