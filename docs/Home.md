# Portafilter Documentation

Portafilter checks TypeScript and checked JavaScript ES modules against adjacent
[VerifiedMark](https://verifiedmark.westness.cc/) Markdown specs. Deno checks
module types and runs the examples. Z3 proves supported contracts.

## Verify your first spec

Install Deno 2.9 and put Z3 on your `PATH`, then run the retry example:

```sh
git clone https://github.com/bradwestness/portafilter.git
cd portafilter
deno task verify examples/retry
```

The [retry spec](https://github.com/bradwestness/portafilter/blob/main/examples/retry/retry.ts.v.md)
pairs with an ordinary named TypeScript export. For a larger example, see the
[Hacker News reader](https://github.com/bradwestness/portafilter/tree/main/examples/hacker-news),
which verifies decisions at the HTTP, JSON, and refresh boundaries. Run
`deno task hn` to open the reader with deterministic sample data.

## Reference

- [TypeScript profile (`verifiedmark-ts/0.1`)](typescript-profile) covers supported types,
  capabilities, contracts, and scenarios.
- [VerifiedMark Core 0.2 conformance](core-conformance) lists the checks
  Portafilter implements and the remaining execution gaps.
- [Site publishing](publishing-site) covers the GitHub Pages workflow.

The wiki is published from the repository's
[`docs/` directory](https://github.com/bradwestness/portafilter/tree/main/docs).
Submit edits there so they are included in the next sync.
