# VerifiedMark 0.5 conformance

Portafilter `v0.6.0`
([JSR `@bradwestness/portafilter`](https://jsr.io/@bradwestness/portafilter))
targets frozen [VerifiedMark Core 0.5](https://github.com/bradwestness/verifiedmark/blob/v0.5.0/SPEC.md) (`verifiedmark-core/0.5`)
with the frozen [TypeScript profile](typescript-profile) (`verifiedmark-ts/0.4`,
[upstream spec](https://github.com/bradwestness/verifiedmark/blob/v0.5.0/profiles/typescript.md)),
emits `verifiedmark-ast/0.5` parsed ASTs (with `unchecked_reason`),
and emits [`verifiedmark-report/0.5`](https://verifiedmark.westness.cc/schemas/verify-report.v0.5.schema.json)
reports with per-subject `evidence[]`, `summary.stub_checks`, and `summary.unchecked_exports`.
The upstream VerifiedMark `v0.5.0` reference and profile corpus are pinned to
`ae5132446998ae684436a29dc481da227708d18f` (`v0.5.0`). Execution conformance
remains partial, as reported in `extensions.core_conformance`: arbitrary
general collections beyond bounded integer arrays and bytes, structured
state/event payloads, optional `coverage`/`mutation` gates, and additional
executable foreign ABIs remain unimplemented and fail closed.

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
- CI runs all 8/8 [upstream TypeScript and checked JavaScript verdicts](https://github.com/bradwestness/verifiedmark/blob/v0.5.0/conformance/typescript-verdicts.json) from frozen VerifiedMark `v0.5.0` (`ae513244`, `verifiedmark-ts/0.4` on `verifiedmark-core/0.5`) and validates the emitted `verifiedmark-report/0.5` reports with the pinned reference. CI also runs the shared proof, examples, counterexample (`default`, `--wide`), and Core `0.3`/`0.4`/`0.5` (`--probe-03`, `--probe-04`, `--probe-05`) checks for both TypeScript and checked JavaScript.

Run `deno task ci` for the structural and executable checks.
Run `deno task conformance:reports ../verifiedmark` with Git, Python 3, and a
neighboring VerifiedMark checkout containing the `v0.5.0` tag (`ae513244`). The
report check runs the reference code from the pinned tag and verifies all 8/8
upstream profile verdicts in the same audit.

## Mandatory execution gates

| Core section | Exercised by the TypeScript profile                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Remaining work                                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 2–5          | Strict UTF-8, portable scalar, byte, bounded integer array (`Array<i32>`, `Array<i64>`, `List<i32>`, `List<i64>`), immutable and mutable (`mut T`) record, and `Option` signatures in both TypeScript and checked JavaScript, constants, permission ceilings, monotonic `Steps`/`Operations` budget ceilings, and entry/exit record invariants with alias rejection.                                                                                                                                           | Arbitrary general collections beyond bounded integer arrays and host capability extensions beyond the documented ports.                     |
| 6–7          | Scalar and byte contract overlays, `- Unchecked: \`<reason>\``opt-out validation, §6.1 no-silent-prose enforcement, §6.5 balanced concrete-only`bool`coverage, checked and mixed-width (`i32`+`i64`) BigInt arithmetic, exact-width bitwise operations, UTF-16 predicates, byte and bounded array loads (`len`,`is_empty`,`load`,`load_u8`, bounded`forall`,`exists`,`count`, and`permutation`),`old(...)`pre-state and frame conditions on`mut T` parameters, and call preconditions across acyclic graphs.   | Arbitrary nested collections and additional imported types.                                                                                 |
| 8            | Scalar, binary, and bounded integer-array tables, fenced byte cases, confined file fixtures, seeded integer, byte, and `buf(len_lo..=len_hi, val_lo..=val_hi)` fuzzing with endpoint coverage and structured witnesses, virtual HTTP bytes, clock, database, filesystem, stdout, and RNG. Simulations run across scalar, portable BigInt, and virtual-host modules in both TS and JS.                                                                                                                          | General structured fixtures, composed fuzz and simulation properties, and binary database and filesystem ports.                             |
| 9            | Finite-string state machines (TS and checked JS), tagged transition results, terminal checks, closed topology, and pure scalar, portable BigInt, and effectful shared-host sequences spanning linked modules with non-empty stdout assertions.                                                                                                                                                                                                                                                                 | Structured state and event payloads.                                                                                                        |
| 10           | Scalar and portable integer/byte interface refinement, snapshot bindings, foreign dependency topology, emitted `sha256:` report digests, trusted SHA-256 and BLAKE3 receipts across Rust/.NET/Wasm/Python/Go profiles, and exact Wasm artifact binding.                                                                                                                                                                                                                                                        | Profile-qualified implementers, structured interface types, published interoperability conventions, and additional executable foreign ABIs. |
| 11           | Native `bool` and `unit` test suites across scalar, BigInt, record, and effectful modules (both TS and checked JS) and stage-specific negative specimens.                                                                                                                                                                                                                                                                                                                                                      | Negative specimens for optional completeness gates.                                                                                         |
| 12           | Canonical diagnostics with witnesses, Full-Count Invariant across obligations and concrete checks, unified Core §12 gate ordering (`parse` -> `dependencies` -> `check` -> `capabilities` -> `export` -> `proof` -> `budget` -> `scenario` -> `simulate` -> `vacuity`) across all pipelines, deterministic static `Steps`/`Operations` budget enforcement, Stage 10 `vacuity` trivial-stub refutation with `summary.stub_checks` and `summary.unchecked_exports`, and emitted report `digests` + `evidence[]`. | Optional `coverage` / `mutation` completeness gates.                                                                                        |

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
