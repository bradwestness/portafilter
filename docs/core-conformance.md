# VerifiedMark 0.2.0 conformance

Portafilter targets [VerifiedMark Core 0.2](https://github.com/bradwestness/verifiedmark/blob/v0.2.0/SPEC.md)
with a [draft TypeScript profile](typescript-profile.md). The Core release is
pinned to `3dcc2150369b735473c713cfd31edaed0d92d289`. Execution conformance
remains partial, as reported in `extensions.core_conformance`.

## What CI checks

- The structural parser accepts all 10 valid Core documents and rejects all
  23 invalid documents from the frozen corpus.
- The pinned reference validator classifies all 11 frozen report fixtures and
  validates reports from successful and deliberately failing Portafilter runs.
- The [paired execution fixtures](../conformance/valid/core/) exercise
  multiple exports, scalar interfaces and bindings, UTF-16 string proofs,
  exhaustive state machines, interaction sequences, portable scalar examples,
  virtual HTTP request and response bytes, portable integer and byte calls,
  immutable and optional record invariants, and seeded stateful host operations.
- CI runs the [upstream TypeScript and checked JavaScript verdicts](https://github.com/bradwestness/verifiedmark/blob/440f4bcf4ec22079a4be5d0c66dba755922cddc6/conformance/typescript-verdicts.json) from VerifiedMark v0.2.2 and validates the emitted reports with the frozen reference. CI also runs the shared proof and counterexample for both TypeScript and checked JavaScript.

Run `deno task ci` for the structural and executable checks.
Run `deno task conformance:reports ../verifiedmark` with Git, Python 3, and a
neighboring VerifiedMark checkout containing the `v0.2.0` tag. The report check
runs the reference code from the pinned tag.
Pass a second checkout path containing the TypeScript draft fixtures to run
the upstream profile verdicts in the same audit.

## Mandatory execution gates

| Core section | Exercised by the TypeScript profile                                                                                                                                                                                                      | Remaining work                                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 2–5          | Strict UTF-8, portable scalar and byte signatures, constants, permission ceilings, and stable scalar-record invariants on arguments and required or optional returns.                                                                    | Complete grammar and portable collections and wrappers, host capabilities, and mutation invariants.                                          |
| 6–7          | Scalar and byte contract overlays, checked BigInt arithmetic, exact-width bitwise operations, UTF-16 predicates, byte loads and bounded quantifiers, and call preconditions across acyclic graphs.                                       | General collections, mixed-width arithmetic, pre-state reasoning, and additional imported types.                                             |
| 8            | Scalar and binary tables, fenced byte cases, confined file fixtures, seeded integer and byte fuzzing, virtual HTTP bytes, clock, database, filesystem, stdout, and RNG. Simulation uses isolated hosts, replay, and signed 64-bit seeds. | General structured fixtures, buffer generators, composed fuzz and simulation properties, and binary database and filesystem ports.           |
| 9            | Finite-string state machines, tagged transition results, terminal checks, closed topology, and pure scalar sequences spanning linked modules.                                                                                            | Structured state and event payloads, effectful sequences, and shared host state across sequence calls.                                       |
| 10           | Scalar and portable integer/byte interface refinement, snapshot bindings, foreign dependency topology, trusted SHA-256 evidence, and exact artifact binding for a pure import-free WebAssembly ABI.                                      | Profile-qualified implementers, structured interface types, BLAKE3 receipts, published interoperability conventions, and other foreign ABIs. |
| 11           | Pure native bool and unit suites and stage-specific negative specimens.                                                                                                                                                                  | Effectful native test suites and negative specimens for the remaining gates.                                                                 |
| 12           | Canonical diagnostics with witnesses, an export gate, and proofs before concrete checks within supported proof modules.                                                                                                                  | Enforce the complete gate order across dependency resolution, lowering, resource budgets, and effects.                                       |

A full claim requires execution evidence for the mandatory gates across Core
sections 2–12. Coverage and mutation checks are optional.

## Dogfooding

The Hacker News case study verifies an immutable record that decides whether a
refresh event can update the feed. The adapter uses the same URL-based port in
production and deterministic scenarios. The HTTP fixture checks request body
bytes and the text-decoding behavior of a malformed response. The portable
fixtures separately exercise cross-module byte preconditions, positive and
absent optional returns, and a failing simulation with the highest valid seed.
[Hacker News case study](../examples/hacker-news/README.md)

Five issues were submitted to VerifiedMark for review.

- Bind trusted receipts to the artifacts they verify. [VerifiedMark #42](https://github.com/bradwestness/verifiedmark/issues/42)
- Clarify endpoint coverage for a one-run fuzz block. [VerifiedMark #43](https://github.com/bradwestness/verifiedmark/issues/43)
- Review the draft TypeScript profile and portable fixtures. [VerifiedMark #44](https://github.com/bradwestness/verifiedmark/issues/44)
- Define how sequence participants bind to implementation modules. [VerifiedMark #45](https://github.com/bradwestness/verifiedmark/issues/45)
- Record effective limits and the manifest inputs that set them in foreign receipts. [VerifiedMark #50](https://github.com/bradwestness/verifiedmark/issues/50)
