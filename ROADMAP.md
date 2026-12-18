# Roadmap

## Now

- Complete the remaining mandatory Core 0.2.0 execution gates. The
  [conformance matrix](docs/core-conformance.md) tracks the work by section,
  including mutation and pre-state proofs, general collection fuzzing,
  effectful sequence and native checks, and gate ordering.
- Review the [draft TypeScript profile](docs/typescript-profile.md) and shared
  fixtures with VerifiedMark.
  [Registration proposal](https://github.com/bradwestness/verifiedmark/pull/51)

## After the first npm release

- Run the public JSR and npm installation workflow against a version published
  to both registries. The JSR release workflow already checks the CLI install
  from JSR on its own.

## Next

- Extend the verified reducer shapes to state-machine events with payloads and
  nested or mutable records.
- Add binary database and filesystem ports and compose multiple verified calls
  within fuzz and simulation properties.
- Add React and Vue fixtures that use the same VerifiedMark-covered TypeScript
  reducer. Exercise a stale refresh response in both components.
- Add Node ESM and bundler consumer fixtures. Support project-local imports and
  configured aliases within the verifier's closed workspace.
- Add a shared deterministic browser scenario runner with thin React and Vue
  adapters. Use fixture-backed effects and assertions on rendered state and
  user interactions.

## Later

- Extend the draft TypeScript profile to a restricted `.tsx` and checked
  `.jsx` subset covering intrinsic elements, text, conditional rendering, and
  selected attributes. Pin the JSX transform and runtime in the verification
  inputs.
- Pair Vue single-file components with scenario specs. Use Vue's toolchain
  to type-check templates and run the compiled components through the shared
  browser scenario runner.
