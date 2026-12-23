# Changelog

## [Unreleased]

## [0.6.0] - 2026-12-22

- Support frozen VerifiedMark `v0.5.0` (`verifiedmark-core/0.5`), Report `0.5`
  (`verifiedmark-report/0.5`), AST `0.5` (`verifiedmark-ast/0.5`), and
  TypeScript Profile `0.4` (`verifiedmark-ts/0.4`) across both TypeScript
  (`*.ts.v.md`) and checked JavaScript (`*.js.v.md`):
  - Parse and validate `- Unchecked: \`<reason>\``on`## Behavior`exports
    (rejecting empty, un-backticked, duplicate, or`## Interface`/`## Tests`directives), serialize`unchecked_reason`in`verifiedmark-ast/0.5`, and
    report`summary.unchecked_exports`.
  - Enforce Core `0.5` §6.1 no-silent-prose (every `## Behavior` export must
    declare a postcondition, executable check/diagram, or `- Unchecked:`) and
    §6.5 balanced concrete-only `bool`/`boolean` coverage at `parse`.
  - Parse, validate arity and binders, evaluate concretely, and lower to Z3
    SMT-LIB2 Core `0.5` §6.3 primitives `exists(i, lo, hi, body)`,
    `count(i, lo, hi, body)`, and `permutation(a, b)` alongside `forall`.
  - Enforce the Core `0.5` §12 Full-Count Invariant and Stage 10 `vacuity`
    trivial-stub non-vacuity checks (`true`/`false` for `bool`/`boolean`, `0`
    for integers/numbers, `""` for `string`/`bytes`), reporting
    `summary.stub_checks`, structured `vacuity` witnesses, and accepting
    `vacuity` in `## Expect Failure`.
  - Preserve backward-compatible federation ingestion for `v0.2`/`v0.3`/`v0.4`
    attestations alongside `v0.5`, and update CI conformance checks to pin
    VerifiedMark `v0.5.0` (`ae513244`) and run `--probe-05`.

## [0.5.0] - 2026-12-21

- Support frozen VerifiedMark `v0.4.0` (`verifiedmark-core/0.4`), Report `0.4`
  (`verifiedmark-report/0.4`), and frozen `verifiedmark-ts/0.3` across both
  TypeScript (`*.ts.v.md`) and checked JavaScript (`*.js.v.md`):
  - Support dedicated `proc` capability in `## Permissions` (`#94`).
  - Support optional `stdin` and `stderr` in inline example tables,
    `#### Case:`, `#### Scenario:`, and the virtual host runner (`#93`).
  - Enforce Core `0.4` parse-time validation for `#### Case:` `returns` vs
    `returns.<field>` mutual exclusion and `after <param>` parameter lookup
    (`#95`), plus `#### Scenario:` `proc` call-count and inbound
    `http response status == <100..=599>` assertions (`#96`), alongside strict
    `## Expect Failure` stage checks (`#97`).
  - Accept both `verifiedmark-report/0.4` (`verifiedmark-core/0.4`) and
    `verifiedmark-report/0.3` (`verifiedmark-core/0.3`) foreign federation
    receipts (including `.wasm` federation with Terrane `0.4`).
  - Pin CI and `scripts/report-conformance.ts` to frozen VerifiedMark `v0.4.0`
    (`e2b7189c`) and run `check-shared-execution.py --probe-04` for both
    `typescript` and `javascript`.

## [0.4.0] - 2026-12-19

- Support frozen VerifiedMark `v0.3.0` (`verifiedmark-core/0.3`), Report `0.3`
  (`verifiedmark-report/0.3`), and frozen `verifiedmark-ts/0.2` across both
  TypeScript (`*.ts.v.md`) and checked JavaScript (`*.js.v.md`):
  - Emit per-subject `evidence[]` (`spec`, `spec_digest`, `core`, `profile`,
    `effective_policy`, `checked_inputs`, `eligible`) alongside `digests`, and
    validate `verifiedmark-report/0.3` `evidence[]` (via `--attestations` or
    sibling `<spec>.verified.json` sidecars) including `eligible`, `core`,
    `profile`, `spec_digest`, `checked_inputs`, `effective_policy`, and
    executable `.wasm` `artifact.digest` / `artifact.abi` matching.
  - Reject 1-run `#### Fuzz` blocks with distinct constant-substituted
    endpoints at `parse` (`#43`).
  - Support scoped HTTP request counts in `#### Scenario:` (`was called <N>
    times` and `was called <N> times in last call`, counting timeouts and
    preserving `last call` across `advance_clock`) (`#67`).
  - Support modeled invocation failure assertions (`Then fails with "<fault>"`
    and `'...'`) settling modeled JS/TS errors while never letting
    infrastructure, unresolved-effect, or `Given` failures satisfy `fails with`
    (`#68`).
  - Support immutable `let <ident> = <expr>` bindings in `#### Simulate`
    (evaluated once per seed in lexical order without re-invoking, rejecting
    `let result`, duplicates, and `- Given` after `let`) (`#70`).
  - Support explicit `participant` and `actor` multi-receiver bindings in
    Mermaid sequence diagrams, rejecting duplicate aliases at `parse` and
    missing or ambiguous bound targets at `dependencies` (`#45`).
  - Pin CI conformance checks to frozen upstream VerifiedMark `v0.3.0`
    (`ba12cc5e`) and run `--probe-03` for both `typescript` and `javascript`.

## [0.3.0] - 2026-12-18

- Support mutable record parameters (`mut T` in specs, non-`readonly` fields in
  TypeScript and checked JavaScript) with entry/exit `## Invariants`, direct
  field mutations (`=`, `+=`, `-=`), alias rejection, `void`/`unit` returns,
  and `old(...)` pre-state and frame-condition reasoning in postconditions.
- Support read-only bounded integer arrays (`Array<i32>`, `Array<i64>`,
  `List<i32>`, `List<i64>` mapped to `readonly bigint[]` / `readonly i32[]` /
  `ReadonlyArray<T>`) with `len`, `is_empty`, `load`, and bounded `forall` Z3
  proofs, array literal tables/cases, and Core §8.4
  `buf(len_lo..=len_hi, val_lo..=val_hi)` fuzz generation with endpoint
  coverage and structured witnesses.
- Support mixed-width integer arithmetic (`i32` + `i64` in the same signature
  or expression) with per-operand width bounds, widening/narrowing checks, and
  overflow refutation across `checked`, `unbounded`, and `bv` modes.
- Enforce optional deterministic `## Limits` resource budgets
  (`- Steps: <= <N>` and `- Operations: <= <N>`) with monotonic ceiling
  inheritance across `_directory.ts.v.md` and `## Implements` at canonical
  stage `budget` (after `proof` and before `scenario` / `simulate`).

## [0.2.0] - 2026-12-18

- Align with frozen `verifiedmark-ts/0.1` in VerifiedMark `v0.2.4`
  (`a025b2b8`), verifying all 8/8 upstream TypeScript and checked JavaScript
  profile verdicts and running both default and `--wide` shared-execution
  checks in CI.
- Support `## Sequence` and `#### Sequence` on portable BigInt modules and
  effectful virtual-host modules (including multi-module `participant Alias as
  workspace/module` bindings, shared virtual host state across calls, and
  non-empty `Note ...: stdout "..."` assertions).
- Allow `## Tests` native suites in both TypeScript and checked JavaScript to
  exercise BigInt, `Uint8Array`, records, and effectful modules via sandboxed
  workspace-confined snapshots without forcing test bodies through the scalar
  proof lowerer.
- Emit `digests` (`sha256:<64 hex>`) in verification reports, accept `blake3:`
  digests and `.py.v.md` (`verifiedmark-python/0.1`) / `.go.v.md`
  (`verifiedmark-go/0.1`) foreign receipts, and allow `## Imports`,
  `## Topology`, and `Given`/`Returns` contracts on effect modules.
- Execute portable BigInt `#### Simulate` multi-seed sweeps with `seed_start`,
  optional `- Given` clauses, first-seed replay determinism checks, and exact
  64-bit seed witnesses across both `.ts.v.md` and `.js.v.md`.
- Unify Core §12 verification gate ordering (`parse` -> `dependencies` ->
  `check` -> `capabilities` -> `export` -> `proof` -> `scenario` -> `simulate`)
  across scalar, integer, and virtual-host pipelines, reporting effect
  signature and unlisted-export failures at `export`.
- Expand checked JavaScript (`.js.v.md`) parity to support `unit`/`void`
  returns, `Uint8Array` bytes, `@typedef` aliases (`i32`, `i64`, immutable
  `readonly` records, `Option<Record>`, finite string-literal unions for
  `## State Machine`), virtual-host scenarios and simulations, and `## Tests`.

## [0.1.2] - 2026-12-18

- Check JavaScript snapshots with Deno's `checkJs` option so shebangs stay
  valid and type errors identify the original source lines.

## [0.1.1] - 2026-12-18

- Verify portable BigInt contracts in checked JavaScript using typed JSDoc
  signatures and the same proof and execution path as TypeScript.

- Check the pinned upstream TypeScript and JavaScript execution verdicts in CI.

- Verify exact JSR releases immediately after publishing and support JSR-only
  installation checks in GitHub Actions.

## [0.1.0] - 2026-12-18

- Publish the Deno CLI and API to JSR and verify the public CLI installation
  from the release workflow.
- Add a draft VerifiedMark TypeScript profile with checked JavaScript, scalar
  signatures, closed calls and topology, exact numeric comparisons, constants,
  concrete cases, and declared negative verification specimens.
- Verify the Hacker News reducer phase diagram and run the reader's HTTP adapter
  against a deterministic GET queue and virtual clock.
- Add the frozen Core 0.2.0 syntax fixtures, reference report validation, and a
  conformance matrix for the remaining execution gates.
- Verify multiple named exports, scalar interfaces and refinement, same-profile
  imports and bindings, and pure Mermaid interaction sequences.
- Prove string predicates over JavaScript UTF-16 code units and check that
  guarded result-field contracts never inspect a missing field on a reachable
  path.
- Support module-level state machines, terminal predicates, seeded replay
  witnesses, and method- and body-aware virtual HTTP scenarios.
- Prove exact portable integers, checked overflow, signed bit-vector operations,
  and immutable scalar-record invariants. Verify byte bounds, bounded
  quantifiers, and integer and byte interface contracts.
- Execute raw binary table fixtures and deterministic integer and byte fuzzing.
- Verify cross-module integer and byte calls, local export lists, function-valued
  constants, and record invariants on present optional returns.
- Check foreign dependency topology and trusted SHA-256 receipts. Link pure,
  import-free Wasm functions with a matching spec and artifact digest.
- Run cross-module scalar sequences and multi-argument virtual-host scenarios.
  Normalize Fetch requests and support binary HTTP fixtures and exact 64-bit
  simulation seeds.
- Verify the Hacker News refresh decision over structured event facts and
  exercise its URL-based request adapter.
- Virtualize database, filesystem, stdout, and seeded randomness through injected
  host methods. Support tagged accepted and rejected state-machine results.
- Exercise local Deno and npm installations and add a public registry smoke workflow.

- Add a Hacker News reader case study with live and offline fixture modes, verified HTTP response decisions, and tests for retries and out-of-order refreshes.
- Add the initial Deno CLI and programmatic verifier with strict TypeScript
  source checks, Z3 proofs, executable examples, and counterexample reports.
- Add a paired HTTP retry policy and async fetch example, an integration test
  suite, and CI checks.
