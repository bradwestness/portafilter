import { loadScenarioImplementation } from "./compiler.ts";
import { evaluate } from "./condition.ts";
import { signatureKey } from "./domain.ts";
import {
  checkSnapshot,
  equals,
  executeRunner,
  prepareRunner,
} from "./examples.ts";
import { injectedHost } from "./host-clauses.ts";
import { declaredImports } from "./imports.ts";
import { enforceOverflowCeiling } from "./limits.ts";
import {
  type Capability,
  type Diagnostic,
  type Inputs,
  type Scalar,
  type SequenceCall,
  type Signature,
  type Spec,
  type SpecDocument,
  type Value,
  VerificationError,
} from "./model.ts";
import type { StepOutcome } from "./simulation.ts";
import { checkTopology, type TopologyUnit } from "./topology.ts";
import { effectSequenceCode, type SequenceRunSpec } from "./virtual-host.ts";
import { readSpec } from "./workspace-spec.ts";
import {
  modulePaths,
  regularPath,
  withinWorkspace,
  workspaceRoot,
} from "./workspace.ts";

export interface EffectModule {
  path: string;
  identity: string;
  basename: string;
  runnerModule: string;
  document: SpecDocument;
  dependencies: Map<string, { unit: EffectModule; permissions: Capability[] }>;
  attestedDependencies: TopologyUnit["dependencies"];
}

export function isFetchClock(signature: Signature): boolean {
  return signature.parameters.map(({ type }) => type).join(",") ===
    "string,Fetch,Clock";
}

export function isEffectDocument(document: SpecDocument): boolean {
  return document.functions.some((fn) =>
    fn.scenarios.length || fn.simulations.length ||
    injectedHost(fn.signature) || isFetchClock(fn.signature)
  );
}

export function positionalInputs(
  signature: Signature,
  args: readonly Scalar[],
): Inputs {
  const params = injectedHost(signature)
    ? signature.parameters.slice(0, -1)
    : signature.parameters.slice(0, 1);
  return Object.fromEntries(
    params.map(({ name }, index) => [name, args[index] ?? ""]),
  );
}

export function checkContractGiven(spec: Spec, inputs: Inputs): boolean {
  return spec.given.every((condition) => evaluate(condition, inputs));
}

export function checkContractReturns(
  spec: Spec,
  inputs: Inputs,
  actual: Value,
): string | undefined {
  for (const contract of spec.contracts) {
    if (contract.when && !evaluate(contract.when, inputs)) continue;
    if (!evaluate(contract.ensures, inputs, actual)) {
      return "Return value violates a declared Returns contract.";
    }
  }
}

export function checkModuleCapabilities(
  document: SpecDocument,
  used: Capability[],
): void {
  const requirements = new Set<Capability>(used);
  const first = document.functions[0];
  const permitted = first?.permissions ?? [];
  for (const spec of document.functions) {
    for (
      const fixture of [
        ...spec.scenarios.flatMap((s) => s.fixtures),
        ...spec.simulations.flatMap((s) => s.fixtures),
      ]
    ) {
      requirements.add(fixture.kind === "store" ? fixture.capability : "http");
    }
    for (const scenario of spec.scenarios) {
      for (const step of scenario.steps) {
        if (step.kind === "store") requirements.add(step.capability);
        else if (step.kind === "called") requirements.add("http");
        else if (step.kind === "stdout") requirements.add("io");
        else if (step.kind === "advance") requirements.add("clock");
      }
    }
  }
  const missing = [...requirements].find((cap) => !permitted.includes(cap));
  if (missing) {
    throw new VerificationError(
      "capabilities",
      `Virtual host use requires the ${missing} capability.`,
    );
  }
}

function validateEffectDoc(document: SpecDocument, imported: boolean): void {
  const first = document.functions[0];
  if (
    document.kind !== "Behavior" || !first ||
    document.implements.length || document.bindings.size ||
    imported && first.expectFailure
  ) {
    throw new VerificationError(
      "dependencies",
      "Effect modules support Behavior specifications without interfaces or bindings.",
    );
  }
  if (
    document.functions.some((spec) =>
      spec.examples.length || spec.cases.length || spec.fuzz.length ||
      spec.machine
    )
  ) {
    throw new VerificationError(
      "capabilities",
      "Effect modules support scenarios, simulations, sequences, and contracts.",
    );
  }
}

export async function loadEffectGraph(
  temp: string,
  rootPath: string,
  root: SpecDocument,
  reports: ReadonlyMap<string, unknown>,
): Promise<EffectModule[]> {
  const workspace = await workspaceRoot(modulePaths(rootPath).parent || ".");
  const loaded = new Map<string, EffectModule>();
  const visiting = new Set<string>();
  const ordered: EffectModule[] = [];
  let count = 0;
  await Deno.mkdir(`${temp}/modules`, { recursive: true });

  async function load(
    path: string,
    document?: SpecDocument,
  ): Promise<EffectModule> {
    try {
      return await loadOne(path, document);
    } catch (error) {
      throw error instanceof VerificationError ? error.inSpec(path) : error;
    }
  }

  async function loadOne(
    path: string,
    document?: SpecDocument,
  ): Promise<EffectModule> {
    const { artifact, parent, basename } = modulePaths(path);
    const directory = await Deno.realPath(parent || ".");
    const resolved = `${directory}/${basename}`;
    const identity = `${resolved}.v.md`;
    if (visiting.has(identity)) {
      throw new VerificationError("dependencies", `Cyclic import at ${path}.`);
    }
    const existing = loaded.get(identity);
    if (existing) return existing;
    visiting.add(identity);

    const paired = document ?? await readSpec(path);
    const first = paired.functions[0];
    const nested = await workspaceRoot(directory);
    const boundary = withinWorkspace(nested, workspace) ? nested : workspace;
    const declared = await declaredImports(
      paired,
      directory,
      boundary,
      reports,
    );
    validateEffectDoc(paired, path !== rootPath);

    const dependencies = new Map<
      string,
      { unit: EffectModule; permissions: Capability[] }
    >();
    const callerPerms = first?.permissions ?? [];
    const callerOverflow = first?.overflow ?? "unbounded";
    for (const [depPath, entry] of declared.paths) {
      const child = await load(depPath);
      const childSpec = child.document.functions[0];
      const childPerms = childSpec?.permissions ?? [];
      enforceOverflowCeiling(
        childSpec?.overflow ?? "unbounded",
        callerOverflow,
        "dependencies",
      );
      for (const cap of childPerms) {
        if (
          !callerPerms.includes(cap) ||
          entry.allow && !entry.allow.includes(cap)
        ) {
          throw new VerificationError(
            "dependencies",
            `Import ${depPath} widens permissions with ${cap}.`,
            entry.line,
          );
        }
      }
      dependencies.set(depPath, { unit: child, permissions: childPerms });
    }
    if (first?.topology) {
      checkTopology(
        {
          path,
          basename,
          dependencies,
          attestedDependencies: declared.attestedDependencies,
        },
        first.topology,
      );
    }
    if (!await regularPath(resolved)) {
      throw new VerificationError(
        "dependencies",
        `Expected a regular paired file at ${artifact}.`,
      );
    }
    const folder = String(count++);
    const runnerModule = `${folder}/${basename}`;
    const snapshot = `${temp}/modules/${runnerModule}`;
    await Deno.mkdir(`${temp}/modules/${folder}`);
    await Deno.writeTextFile(snapshot, await Deno.readTextFile(resolved));
    const { exports, extraExports } = await loadScenarioImplementation(
      temp,
      snapshot,
    );
    await checkSnapshot(temp, snapshot);
    checkModuleCapabilities(
      paired,
      exports.flatMap(({ capabilities }) => capabilities),
    );
    const byName = new Map(exports.map((item) => [item.signature.name, item]));
    if (
      extraExports.length || byName.size !== paired.functions.length ||
      paired.functions.some((spec) => {
        const found = byName.get(spec.signature.name);
        return !found ||
          signatureKey(found.signature) !== signatureKey(spec.signature);
      })
    ) {
      throw new VerificationError(
        "export",
        "Behavior must declare every exported function with a matching signature.",
      );
    }
    const mod: EffectModule = {
      path,
      identity,
      basename,
      runnerModule,
      document: paired,
      dependencies,
      attestedDependencies: declared.attestedDependencies,
    };
    visiting.delete(identity);
    loaded.set(identity, mod);
    ordered.push(mod);
    return mod;
  }

  await load(rootPath, root);
  return ordered;
}

interface ResolvedEffectCall extends SequenceCall {
  seed: number;
  target: EffectModule;
  fn: Spec;
  inputs: Inputs;
  moduleIndex: number;
  host: boolean;
}

function collectModules(root: EffectModule): Map<string, EffectModule[]> {
  const seen = new Set<string>();
  const map = new Map<string, EffectModule[]>();
  function visit(mod: EffectModule): void {
    if (seen.has(mod.path)) return;
    seen.add(mod.path);
    const title = mod.document.title;
    map.set(title, [...(map.get(title) ?? []), mod]);
    for (const { unit } of mod.dependencies.values()) visit(unit);
  }
  visit(root);
  return map;
}

function resolveEffectCall(
  root: EffectModule,
  modules: Map<string, EffectModule[]>,
  moduleIndexByRunner: Map<string, number>,
  runnerFiles: string[],
  participants: Map<string, string | undefined>,
  seed: number,
  call: SequenceCall,
): ResolvedEffectCall {
  const title = participants.get(call.receiver);
  const candidates = title === undefined ? [root] : modules.get(title) ?? [];
  const target = candidates.length === 1 ? candidates[0] : undefined;
  if (!target) {
    throw new VerificationError(
      "dependencies",
      `Sequence participant ${call.receiver} must name one verified module.`,
      call.line,
    );
  }
  const fn = target.document.functions.find(({ signature }) =>
    signature.name === call.name
  );
  if (!fn) {
    throw new VerificationError(
      "scenario",
      "Sequence must call a declared function with matching arity.",
      call.line,
    );
  }
  const host = injectedHost(fn.signature);
  const expectedParams = host
    ? fn.signature.parameters.slice(0, -1)
    : fn.signature.parameters.slice(0, 1);
  if (
    call.args.length !== expectedParams.length ||
    expectedParams.some(({ type }, i) => type !== typeof call.args[i])
  ) {
    throw new VerificationError(
      "scenario",
      "Sequence must call a declared function with matching arity and types.",
      call.line,
    );
  }
  let moduleIndex = moduleIndexByRunner.get(target.runnerModule);
  if (moduleIndex === undefined) {
    moduleIndex = runnerFiles.length;
    runnerFiles.push(target.runnerModule);
    moduleIndexByRunner.set(target.runnerModule, moduleIndex);
  }
  return {
    ...call,
    seed,
    target,
    fn,
    inputs: positionalInputs(fn.signature, call.args),
    moduleIndex,
    host,
  };
}

function seqFail(
  call: ResolvedEffectCall,
  message: string,
  actual?: Value,
  expected = call.expected,
): Diagnostic {
  return {
    severity: "error",
    stage: "scenario",
    line: call.line,
    target: call.name,
    message,
    witness: {
      kind: "scenario",
      seed: call.seed,
      inputs: call.inputs,
      actual,
      expected,
    },
  };
}

export async function checkEffectSequences(
  temp: string,
  index: number,
  root: EffectModule,
): Promise<{ checked: number; failure?: Diagnostic }> {
  const sequences = root.document.sequences;
  if (!sequences.length) return { checked: 0 };
  const modules = collectModules(root);
  const runnerFiles: string[] = [];
  const indexByRunner = new Map<string, number>();
  const resolved: { seed: number; calls: ResolvedEffectCall[] }[] = [];
  for (const seq of sequences) {
    const calls = seq.calls.map((call) =>
      resolveEffectCall(
        root,
        modules,
        indexByRunner,
        runnerFiles,
        seq.participants,
        seq.seed,
        call,
      )
    );
    for (const call of calls) {
      if (!checkContractGiven(call.fn, call.inputs)) {
        return {
          checked: 0,
          failure: seqFail(
            call,
            "Sequence input violates a Given clause.",
            undefined,
            undefined,
          ),
        };
      }
    }
    resolved.push({ seed: seq.seed, calls });
  }
  const runSpecs: SequenceRunSpec[] = resolved.map(({ seed, calls }) => ({
    seed,
    calls: calls.map((call) => ({
      moduleIndex: call.moduleIndex,
      name: call.name,
      host: call.host,
      args: call.args,
    })),
  }));
  const runner = await prepareRunner(
    temp,
    `effect-sequence-${index}`,
    effectSequenceCode(runnerFiles, runSpecs),
  );
  const outputs = await executeRunner<StepOutcome[][]>(temp, runner);
  for (const [sIdx, seq] of resolved.entries()) {
    const outcomes = outputs[sIdx] ?? [];
    for (const [cIdx, call] of seq.calls.entries()) {
      const outcome = outcomes[cIdx];
      if (!outcome || outcome.error) {
        return {
          checked: sIdx,
          failure: seqFail(
            call,
            outcome?.error ?? "Sequence call failed.",
            outcome?.value,
          ),
        };
      }
      if (call.stdout !== undefined && outcome.stdout !== call.stdout) {
        return {
          checked: sIdx,
          failure: seqFail(
            call,
            "Sequence stdout does not match.",
            outcome.stdout,
            call.stdout,
          ),
        };
      }
      if (
        outcome.value === undefined ||
        call.expected !== undefined && !equals(outcome.value, call.expected)
      ) {
        return {
          checked: sIdx,
          failure: seqFail(
            call,
            "Sequence return value does not match.",
            outcome.value,
          ),
        };
      }
      const contractErr = checkContractReturns(
        call.fn,
        call.inputs,
        outcome.value,
      );
      if (contractErr) {
        return {
          checked: sIdx,
          failure: seqFail(call, contractErr, outcome.value),
        };
      }
    }
  }
  return { checked: sequences.length };
}
