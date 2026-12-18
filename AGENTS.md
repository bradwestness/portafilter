# Portafilter

- Build Portafilter as a Deno-first TypeScript development tool. Keep
  application modules independent of the verifier.
- Pair `*.ts.v.md` specifications with ordinary `*.ts` modules. Give unsupported
  source constructs explicit diagnostics, and preserve JavaScript semantics in
  proofs.
- Keep each TypeScript source file at or below 500 lines and functions within
  the complexity limit enforced by Deno lint.
- Run `deno task ci` and `deno publish --dry-run` before opening a PR. Add
  regression coverage for proof soundness, parser changes, and diagnostics.
- Update the changelog and the relevant docs when behavior changes. Use focused
  branches and squash merges for changes after bootstrap.
