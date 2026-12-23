# VerifiedMark TypeScript profile

**Status:** Frozen `verifiedmark-ts/0.4` ([VerifiedMark `v0.5.0`](https://github.com/bradwestness/verifiedmark/blob/v0.5.0/profiles/typescript.md) · [canonical spec](https://github.com/bradwestness/verifiedmark/blob/main/profiles/typescript.md))\
**Profile ID:** `verifiedmark-ts/0.4`\
**Tool release:** [Portafilter `v0.6.0`](https://github.com/bradwestness/portafilter/releases/tag/v0.6.0) ([JSR `@bradwestness/portafilter`](https://jsr.io/@bradwestness/portafilter))\
**Core baseline:** [VerifiedMark Core 0.5](https://github.com/bradwestness/verifiedmark/blob/v0.5.0/SPEC.md) (`verifiedmark-core/0.5`)

Pair `name.ts.v.md` with `name.ts` and `name.js.v.md` with `name.js`.
A Behavior section declares every named runtime function export. TypeScript
signatures name required parameters, their types, and the return type. Checked
JavaScript supplies the same signature with `@param` and `@returns` JSDoc
annotations. Both artifacts pass the host type checker. A function may be
declared directly, initialized as a `const` arrow or function expression,
or named by a local export list using its declared name.

## Proof subset

Required parameters can be `number`, `string`, `boolean`, or local aliases of
finite string-literal unions. Branches use strict equality and inequality, finite numeric ordering, and boolean
connectives. Proofs cover all numbers, including NaN, infinities, and signed zero,
and all strings. The verifier partitions each open domain at the compared
literals and, for numeric ordering, at the intervening IEEE 754 intervals.
The portable spellings `f64`, `bool`, and `unit` map to `number`,
`boolean`, and `void`. String contracts support emptiness, UTF-16 length
comparisons to bounded integer literals, prefix, suffix, substring, and ASCII
character classes. String proofs preserve individual UTF-16 code units, including
unpaired surrogates. Arithmetic, coercion, and narrowing casts require further
profile rules.

A function can return scalar literals, its scalar arguments, or plain records
of scalar literals. Named local helpers and named imports from paired workspace
modules can appear in tail-return position with argument references or
literals. The call graph is finite and acyclic. Each import resolves to
a specification paired with the referenced source. Both must be verified, and the
caller must establish the callee's preconditions and respect its capability
ceiling. `pure` allows no effect or record allocation. `alloc` additionally
allows constructing a plain record. An ancestor `_directory.ts.v.md` can declare a ceiling. Descendants may inherit the ceiling or narrow it with supported Core permission directives. An optional `## Topology` Mermaid flowchart
covers the reachable import graph using module basenames and exact effective
capability sets. Scalar constants can appear in contracts and examples.
Concrete cases accept inline values, fenced text, or spec-local UTF-8 text files.
Tables support an optional seed, empty stdout for pure functions, and implicit
unit returns. Directory and module `Overflow` and optional static budget (`- Steps: <= N` or `- Operations: <= N`) directives participate in monotonic ceiling checks; when declared, deterministic worst-case operation budgets are enforced at canonical stage `budget` after `proof` and before `scenario` / `simulate`. Integer arithmetic requires a portable integer implementation model.

## Portable integers, bytes, and records

Checked JavaScript can declare `bigint`, `boolean`, `Uint8Array`, `readonly bigint[]` / `ReadonlyArray<i32|i64>`, `void`, and JSDoc
`@typedef` aliases (`@typedef {bigint} i32`, `@typedef {bigint} i64`, immutable
`@typedef {{ readonly field: type }} Name` and mutable `@typedef {{ field: type }} Name` records, `Record | null` optional
returns, and finite string-literal unions) in `@param` and `@returns` tags. The
verifier checks the JavaScript snapshot with `checkJs` and lowers it through the
same proof and execution pipelines as TypeScript. A plain `bigint` annotation
binds the Core signed 64-bit input or result boundary.

`int` and `i64` map to TypeScript `bigint`. Declare `type i32 = bigint` to
distinguish the signed 32-bit domain. Functions may mix `i32` and `i64`
parameters, fields, and returns; the verifier checks exact signed bounds per
operand width, widens mixed `i32`/`i64` operations to `i64`, and verifies
narrowing returns against their declared width. The `unbounded` mode permits mathematical
integer intermediates. The `checked` mode proves intermediate range safety,
including reachable guards, and checks signed division and remainder. In
`bv` mode contracts use signed wraparound. Source arithmetic that may overflow
uses an explicit `BigInt.asIntN` with a declared width. Fixed-width shifts
check their counts. Reports serialize exact integer witnesses as decimal strings.

`bytes` maps to an ordinary, non-shared, non-detached `Uint8Array` with
intrinsic length and index behavior. `Array<i32>`, `Array<i64>`, `List<i32>`,
and `List<i64>` map to read-only integer arrays (`readonly bigint[]`,
`readonly i32[]`, `ReadonlyArray<i64>`). Their contents remain stable during
the verified call. Contracts support content equality, `len`,
`is_empty`, `load` / `load_u8`, bounded `forall`, `exists`, `count`, and `permutation`. The source can use
`BigInt(data.length)` and `BigInt(data[index])` or `xs[index]` with a literal
index or a checked `Number` conversion. Tables and cases support byte literals,
array literals (`[1, 2, 3]`), and raw `@file(...)` fixtures. A fenced text case
encodes its contents as UTF-8. Byte witnesses use lowercase hexadecimal and
array witnesses use decimal string arrays.

Named `readonly` records of integer and boolean fields can declare
`## Invariants`. Input invariants are assumed and return invariants are
proved. Mutable record parameters (`mut T` in the spec, backed by records with
non-`readonly` fields in TS/JSDoc) assume `## Invariants` on entry, allow
direct field mutations (`obj.field = ...`, `+=`, `-=`), prove `## Invariants`
on exit, forbid aliasing of two parameters of the same mutable record type, and
support `old(...)` pre-state expressions and frame conditions in postconditions.
Record arguments are plain data values with stable own scalar fields.
Getter properties and proxies are outside that domain. `Option<Record>` maps
to `Record | null` on implementation returns. A present result must satisfy
the record invariant, and a contract must guard `unwrap(result).field` by
establishing that the result is present.

The portable proof model supports acyclic same-profile calls with boolean,
integer, and byte signatures. It proves each call's argument width and
preconditions. Interface imports use the same snapshot binding and refinement
rules as the scalar proof model.

## State machines

A function-bound `#### State Machine` or module-level `## State Machine`
contains a fenced `stateDiagram-v2`. Use the `Verify` directive with a
backtick-delimited function name to disambiguate a module-level diagram.
The step function takes finite string-literal state and event parameters and
returns a state string or the rejection string specified with `- Rejected:`.
The default rejection string is `"rejected"`. An `Accepted` directive selects
tagged records with a `kind` field and a destination `state` on the accepted
variant. Labels match the declared variants exactly. Every listed transition must return its destination,
and every omitted pair must return `"rejected"`. A start marker, when present,
requires every declared state to be reachable. Every declared event appears
on a transition. State and event unions provide the exhaustive input domain.
A declared `Terminal check` is verified against the terminal markers for every
state. `sequenceDiagram` checks execute across pure scalar, portable BigInt, and
effectful virtual-host modules, check return values and `Note ...: stdout`
assertions, share virtual host state across sequential effectful calls, and
carry a replay seed. A single unbound receiver addresses the local module. Use
`participant Alias as workspace/module` to identify receivers across the
verified module graph.

## Virtual HTTP and clock

The scenario subset binds one or more exported functions with either an ordinary
string URL argument followed by explicitly typed `Fetch` and `Clock` ports, or
positional scalar arguments followed by a trailing `Host` parameter, in both
TypeScript and checked JavaScript. Effect modules may declare `## Imports`,
`## Topology`, `Given`/`Returns` contracts checked on concrete invocations,
`#### Scenario:`, `#### Simulate`, and `## Sequence` blocks. Each scenario or
sequence starts with a fresh virtual host.

An HTTP setup clause declares a method, URL, status, and quoted text or raw
byte body. Repeated setups for a method and URL form a queue. The UTC clock
setup supplies epoch milliseconds to the injected clock. Invocation supplies
the URL argument and the verifier binds both injected functions. A scenario can
advance the clock between invocations. The virtual fetch accepts a string,
`URL`, or `Request` as allowed by the source port. Native request normalization
applies before fixture lookup. Assertions support exact return equality,
substring checks on text returns, and HTTP call presence, absence, or exact
request bytes. A request with no matching fixture fails.

An alternative signature takes positional string, number, or boolean
arguments followed by a `Host` parameter.
Its methods cover `dbGet`, `dbSet`, `dbDelete`, `fsRead`, `fsWrite`,
`fsDelete`, `write`, `random`, `now`, and `fetch`. Each method requires
its corresponding capability. A run preserves storage between invocations,
captures stdout for the current invocation, and uses its declared RNG seed.
Simulation replay compares return values, stdout, and tracked resource usage.

## Interfaces and imports

An `## Interface` document has no paired implementation. Interface signatures
use scalar and portable integer and byte types. `## Implements` proves permission and limit compatibility,
exact signatures, interface postconditions, and that the implementation admits
every input admitted by the interface. `## Bindings` chooses a concrete module
for interface imports. Bindings link during verification in the temporary
snapshot. Modules using bindings need their own production linking step.

`## Imports` can declare workspace-confined TypeScript and checked JavaScript
spec paths and further attenuate their permissions. Resolved artifacts must
be regular files within the workspace. A foreign dependency (`.rs.v.md`,
`.cs.v.md`, `.wasm.v.md`, `.trn.v.md`, `.py.v.md`, `.go.v.md`) requires a
trusted passing report from the matching profile and the exact SHA-256 or BLAKE3
digest of the imported Markdown in a `verifiedmark-report/0.5` (or `0.4`/`0.3`) `evidence[]`
entry (`eligible: true`, matching `core`, `profile`, `spec_digest`,
`checked_inputs`, and `effective_policy`). Portafilter emits `digests`
(`sha256:<64 hex>`) and per-subject `evidence[]` for verified specifications in
its JSON reports. Supply foreign reports through sibling `<spec>.verified.json`
sidecars, `verify(paths, { foreignAttestations })`, or `--attestations=FILE`.
The attestation file is a JSON array of objects with a `spec` path relative to
the current directory and a `report` object.

An executable `.wasm` import additionally requires an import-free artifact
whose digest and ABI match `evidence[].artifact.digest` and
`evidence[].artifact.abi` in that same report. The foreign spec declares
`pure`, an explicit overflow mode, and an unconditional result equality.
The ABI supports `bool`, `i32`, and `i64` with ordinary WebAssembly function
exports. The trusted producer's receipt is the evidence for the foreign
implementation's guarantees.

## Fuzz, simulation, and native tests

Fuzz blocks can exercise integer, byte-length, `buf(len_lo..=len_hi, val_lo..=val_hi)` bounded array/byte buffer, and ASCII ranges with
deterministic seeds. The endpoints are included and a failure records its
seed and structured witness inputs. Simulations run in a fresh virtual host for every seed and replay the
first run. Seed ranges extend to the signed 64-bit maximum. JSON reports
preserve the exact integer token. In the programmatic report, wide seeds
expose their decimal spelling through the `rawJSON` property.

A TypeScript or checked JavaScript `## Tests` suite can declare private
zero-argument `bool` or `unit` functions (including tests that exercise BigInt,
`Uint8Array`, records, and virtual-host modules via workspace-confined imports).
The verifier type-checks and runs a sandboxed snapshot without adding production
exports.

## Conformance

A negative specimen may declare an expected verification stage and diagnostic substring. Such a specimen cannot be imported by a verified module.

Use the paired sources under `conformance/valid` and `conformance/invalid` for
positive and negative implementation tests. A tool must fail closed on Core
constructs and profile features it does not implement. This profile reference describes [Portafilter `v0.6.0`](https://github.com/bradwestness/portafilter/releases/tag/v0.6.0)
([`jsr:@bradwestness/portafilter`](https://jsr.io/@bradwestness/portafilter))
implementing frozen `verifiedmark-ts/0.4` as published in VerifiedMark `v0.5.0`.
