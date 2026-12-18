# Portafilter

Portafilter is a Deno-first verifier for ordinary TypeScript ES modules. It pairs
VerifiedMark Markdown specs with named exports, checks TypeScript and capability
boundaries, proves contracts with Z3, and executes Markdown examples. Application
modules have zero runtime dependencies on Portafilter.

## Repository layout

- `mod.ts` and `cli.ts` expose the programmatic and command-line entry points.
- `src/` contains spec parsing, TypeScript lowering, capability checks, proof
  execution, example execution, and diagnostic reporting.
- `examples/retry/` is the small reference example for a verified decision used
  by an async client.
- `examples/hacker-news/` is the end-to-end case study. It uses the retry policy
  in the reader and exercises HTTP, JSON, and refresh behavior with fixtures.
- `tests/` contains verifier integration and regression tests. Example-specific
  Deno tests live beside the examples.

## Spec-first workflow

1. **Write the spec first.** For a new verified module or a change to observable
   behavior, add or update its adjacent `<module>.ts.v.md` before editing
   `<module>.ts`. Specify the named export, its least-privilege permissions,
   its `Given`, `When`, and `Returns` clauses, and examples for important
   boundaries and failure cases. Keep the contract reviewable on its own.
2. **Treat the spec as authoritative.** The implementation must satisfy the
   declared contract for the full domain admitted by its `Given` clauses.
   Strengthen or weaken a contract only when the intended behavior changes. For
   a verifier regression, preserve the contract and add a case that reproduces
   the wrong verdict.
3. **Verify through the public entry point.** Run
   `deno task verify path/to/module.ts.v.md` while iterating. Confirm that a
   deliberate violation of a new proof rule produces a failure and a concrete
   witness when applicable. Native Deno tests cover orchestration, integration,
   and behavior outside the supported proof subset.
4. **Document gaps where they occur.** If a required contract cannot be expressed
   or proved with the current TypeScript subset, identify the missing support and
   describe what the Deno tests cover. Carry genuine spec or verifier gaps into
   the dogfooding notes.

## Dogfooding

- Prefer putting Portafilter's own pure decisions, classification, or validation
  behind paired specs wherever the supported subset can express the real
  behavior. Use the ordinary verifier on those modules and include their path
  in the CI verification task as they are added.
- Exercise significant parser, capability, proof, CLI, or sample changes through
  a real paired module or the Hacker News case study. Use the retry example for
  a small policy and the reader for changes that touch HTTP boundaries, malformed
  data, or async ordering. Extend the relevant example when it can show the
  behavior naturally.
- Use injected effects and fixtures for repeatable execution. Exercise both
  successful behavior and a relevant failure or boundary case. Use the reader's
  offline mode for repeatable checks and the live mode for an optional smoke test.
- After significant work, briefly record what was verified and any awkward
  authoring, diagnostic, or modeling gaps in the PR or handoff. Keep the smallest
  useful reproduction. Track actionable Portafilter work in `ROADMAP.md` and
  prepare spec changes or conformance fixtures for the sibling VerifiedMark
  repository at `../verifiedmark` when the gap belongs upstream.

## Engineering invariants

- Use strict, idiomatic TypeScript, named ES module exports, and native Deno tooling.
  Keep app adapters small and pass effects as ordinary functions. Use explicit
  diagnostics for unsupported syntax, capability use, and undecided proofs.
- Model JavaScript runtime semantics in proofs. Preserve strict equality for
  `number`, including the behavior of `NaN` and signed zero. Require evidence
  for any new numeric, string, or coercion semantics before proving against them.
- Keep verification outcomes, reports, and concrete witnesses deterministic for
  the same inputs and tool versions. Use local fixtures, injected effects, and
  explicit completion control in tests.
- Keep TypeScript files at or below 500 lines and functions within the complexity
  limit enforced by Deno lint. Decompose by responsibility.

## Review and repository hygiene

- Work on focused branches and use squash merges after CI passes. For significant
  parser, capability, proof, or CLI changes, use the
  [review-loop skill](.agents/skills/review-loop/SKILL.md) when the workflow is
  available. Resolve confirmed high-severity or critical findings and add
  focused regression coverage. Documentation-only edits use normal review.
- Keep `README.md`, the case study, and affected examples in sync with behavior
  changes. Add notable shipped changes to `CHANGELOG.md` under `[Unreleased]`
  and keep `ROADMAP.md` forward-looking.

## Verification commands

Run these from the repository root before opening a PR:

```sh
deno task ci
deno publish --dry-run
```

For a focused check of the reference cases:

```sh
deno task verify examples/retry examples/hacker-news
deno task hn:build
deno test --allow-read examples/hacker-news/reader.test.ts
```
