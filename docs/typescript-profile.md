# VerifiedMark TypeScript profile

**Status:** Draft for upstream review\
**Profile ID:** `verifiedmark-ts/0.1`\
**Core baseline:** [VerifiedMark Core 0.2](https://github.com/bradwestness/verifiedmark/blob/main/SPEC.md)

Pair `name.ts.v.md` with `name.ts` and `name.js.v.md` with `name.js`.
A Behavior section binds one explicitly named ES module function. TypeScript
signatures name required parameters, their types, and the return type. Checked
JavaScript supplies the same signature with `@param` and `@returns` JSDoc
annotations. Both artifacts pass the host type checker.

## Proof subset

Required parameters can be `number`, `string`, `boolean`, or local aliases of
finite string-literal unions. Branches use strict equality and inequality, finite numeric ordering, and boolean
connectives. Proofs cover all numbers, including NaN, infinities, and signed zero,
and all strings. The verifier partitions each open domain at the compared
literals and, for numeric ordering, at the intervening IEEE 754 intervals.
Arithmetic,
coercion, and narrowing casts require further profile rules.

A function can return scalar literals, its scalar arguments, or plain records
of scalar literals. Named local helpers and named imports from paired sibling
modules can appear in tail-return position with argument references or
literals. The call graph is finite and acyclic. Each sibling import resolves to
one adjacent spec and its implementation. Both must be verified, and the
caller must establish the callee's preconditions and respect its capability
ceiling. `pure` allows no effect or record allocation. `alloc` additionally
allows constructing a plain record. An ancestor `_directory.ts.v.md` can declare a ceiling. Descendants may inherit the ceiling or narrow it with supported Core permission directives. An optional `## Topology` Mermaid flowchart
covers the reachable import graph using module basenames and exact effective
capability sets. Scalar constants can appear in contracts and examples.
Concrete cases accept inline values, fenced text, or spec-local UTF-8 text files.

## State machines

A function-bound `#### State Machine` contains a fenced `stateDiagram-v2`.
The step function takes finite string-literal state and event parameters and
returns a state string or the reserved string `"rejected"`. Labels match the
declared variants exactly. Every listed transition must return its destination,
and every omitted pair must return `"rejected"`. A start marker, when present,
requires every declared state to be reachable. Every declared event appears
on a transition. State and event unions provide the exhaustive input domain.

## Virtual HTTP and clock

The scenario subset binds one async function with an ordinary string URL
argument followed by two explicitly typed injected functions. Their profile
type names are `Fetch` and `Clock`. The function reads an injected GET response
and clock value and returns a plain record. Scenario modules declare
`alloc`, `async`, `http`, and `clock`. Each scenario starts with a fresh
virtual host.

An HTTP setup clause declares a GET URL, status, and quoted text body using
Core scenario syntax. Repeated setups for one URL form a queue. The Core UTC
clock setup supplies epoch milliseconds to the injected clock. Invocation
supplies the URL argument and the verifier binds the two injected arguments.
A scenario can advance the clock between invocations and reuse its fixture queue.
Assertions support exact return equality and HTTP call presence or absence.
A call with no matching fixture fails. Scenario verdicts cover the concrete
fixtures. The clock may advance between invocations.

## Fuzz, simulation, and native tests

Fuzz blocks can exercise scalar integer and ASCII ranges with deterministic
seeds. The endpoints are included and a failure records its seed. HTTP and clock
simulations run in a fresh virtual host for every seed and replay the first run.
The current subset uses fixed HTTP fixtures and an injected clock.

A TypeScript `## Tests` suite can declare private zero-argument `bool` or `unit`
functions. The verifier type-checks and runs a snapshot without adding
production exports.

## Conformance

A negative specimen may declare an expected post-parse stage and diagnostic substring. Such a specimen cannot be imported by a verified module.

Use the paired sources under `conformance/valid` and `conformance/invalid` for
positive and negative implementation tests. A tool must fail closed on Core
constructs and profile features it does not implement. This draft describes
Portafilter's implemented subset pending review in VerifiedMark.
