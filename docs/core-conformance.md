# VerifiedMark 0.2.0 conformance

Portafilter targets [VerifiedMark Core 0.2](https://github.com/bradwestness/verifiedmark/blob/v0.2.0/SPEC.md)
with the [draft TypeScript profile](https://github.com/bradwestness/portafilter/wiki/typescript-profile). The Core release is
pinned to `3dcc2150369b735473c713cfd31edaed0d92d289`. The execution profile is
partial. JSON verification reports disclose this under `extensions.core_conformance`.

## What CI checks

- The native structural parser accepts all 10 valid Core documents and rejects all
  23 invalid documents from the frozen corpus.
- The pinned VerifiedMark reference validator classifies all 11 frozen report
  fixtures and validates reports from a successful Portafilter run and an
  intentionally failing state-machine verification.
- Portafilter verifies its own solver verdict classifier, the retry example,
  the Hacker News reader's specs, and the draft profile's executable fixtures.
  Regression tests exercise reachable call preconditions, hidden state transitions,
  malformed specs, JavaScript numeric witnesses, virtual HTTP failures, and a
  declared expected proof failure.

Run the structural and executable checks with `deno task ci`. Run
`deno task conformance:reports ../verifiedmark` with a neighboring VerifiedMark
checkout containing the `v0.2.0` tag, Git, and Python 3. The report check runs the
reference code from the pinned tag regardless of the checkout's current branch.

## Remaining mandatory execution gates

| Core section | Remaining work                                                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2–5          | Complete Core grammar and typed values, the full capability vocabulary, and structural invariants. The profile enforces monotone permission manifests for supported capabilities. |
| 6–7          | Arithmetic and bit-vector lowering, portable numeric domains, string and collection primitives, contracts over records and mutations, and all arithmetic modes.                   |
| 8            | Binary and structured fixtures, the full virtual host, and general fuzz and simulation generators. Scalar fuzzing and HTTP/clock simulation with replay run in CI.                |
| 9            | Interaction sequences and full state-machine semantics. The draft's state-machine and same-language topology subsets run in CI.                                                   |
| 10           | Interfaces and refinement, compile-time bindings, federated imports, and digest validation.                                                                                       |
| 11           | General effectful test suites and expected failures at unsupported gates. Pure bool and unit suites and post-parse negative expectations run in CI.                               |
| 12           | Full gate coverage and ordering across the supported stages.                                                                                                                      |

A passing structural corpus or valid report is evidence for that layer. A full
execution conformance claim requires implementing the mandatory gates above and
adding paired artifact fixtures that exercise them.
