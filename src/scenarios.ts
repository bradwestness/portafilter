import {
  checkContractGiven,
  checkContractReturns,
  checkEffectSequences,
  type EffectModule,
  loadEffectGraph,
  positionalInputs,
} from "./effect-sequence.ts";
import { equals, executeRunner, prepareRunner } from "./examples.ts";
import type {
  Diagnostic,
  Inputs,
  ScenarioStep,
  Spec,
  SpecDocument,
} from "./model.ts";
import {
  checkSimulation,
  simulationRuns,
  type StepOutcome,
} from "./simulation.ts";
import { scenarioCode } from "./virtual-host.ts";

export interface EffectResult {
  identities: string[];
  scenarios: number;
  sequences: number;
  simulations: number;
  failure?: Diagnostic;
}

async function runModuleScenarios(
  temp: string,
  modIndex: number,
  mod: EffectModule,
  result: EffectResult,
): Promise<Diagnostic | undefined> {
  for (const [fnIndex, spec] of mod.document.functions.entries()) {
    if (!spec.scenarios.length) continue;
    const runner = await prepareRunner(
      temp,
      `scenarios-${modIndex}-${fnIndex}`,
      scenarioCode(spec, spec.scenarios, `./modules/${mod.runnerModule}`),
    );
    const checked = checkScenarios(
      spec,
      await executeRunner<StepOutcome[][]>(temp, runner),
    );
    result.scenarios += checked.checked;
    if (checked.failure) {
      return {
        ...checked.failure,
        spec: mod.path,
        target: spec.signature.name,
      };
    }
  }
  const seq = await checkEffectSequences(temp, modIndex, mod);
  result.sequences += seq.checked;
  if (seq.failure) return { ...seq.failure, spec: mod.path };
}

async function runModuleSimulations(
  temp: string,
  modIndex: number,
  mod: EffectModule,
  result: EffectResult,
): Promise<Diagnostic | undefined> {
  for (const [fnIndex, spec] of mod.document.functions.entries()) {
    if (!spec.simulations.length) continue;
    const planned = simulationRuns(spec.simulations);
    const runner = await prepareRunner(
      temp,
      `simulation-${modIndex}-${fnIndex}`,
      scenarioCode(
        spec,
        planned.map(({ run }) => run),
        `./modules/${mod.runnerModule}`,
      ),
    );
    const checked = checkSimulation(
      spec,
      planned,
      await executeRunner<StepOutcome[][]>(temp, runner),
    );
    result.simulations += checked.checked;
    if (checked.failure) {
      return {
        ...checked.failure,
        spec: mod.path,
        target: spec.signature.name,
      };
    }
  }
}

export async function runEffects(
  temp: string,
  path: string,
  document: SpecDocument,
  checked: ReadonlySet<string>,
  reports: ReadonlyMap<string, unknown>,
): Promise<EffectResult> {
  const modules = (await loadEffectGraph(temp, path, document, reports)).filter(
    ({ identity }) => !checked.has(identity),
  );
  const result: EffectResult = {
    identities: modules.map(({ identity }) => identity),
    scenarios: 0,
    sequences: 0,
    simulations: 0,
  };
  for (const [index, mod] of modules.entries()) {
    const failure = await runModuleScenarios(temp, index, mod, result);
    if (failure) {
      result.failure = failure;
      return result;
    }
  }
  for (const [index, mod] of modules.entries()) {
    const failure = await runModuleSimulations(temp, index, mod, result);
    if (failure) {
      result.failure = failure;
      return result;
    }
  }
  return result;
}

function assertionError(
  step: ScenarioStep,
  outcome: StepOutcome | undefined,
): string | undefined {
  if (!outcome || outcome.error) {
    return outcome?.error ?? "Scenario did not return a result.";
  }
  if (
    step.kind === "returns" &&
    (outcome.value === undefined || !equals(outcome.value, step.expected))
  ) {
    return "Scenario return value does not match.";
  }
  if (
    step.kind === "contains" &&
    (typeof outcome.value !== "string" ||
      !outcome.value.includes(step.expected))
  ) {
    return "Scenario return value does not contain the expected text.";
  }
  if (
    step.kind === "stdout" &&
    (step.contains
      ? !outcome.stdout.includes(step.expected)
      : outcome.stdout !== step.expected)
  ) return "Scenario stdout assertion failed.";
  if (step.kind === "store") {
    const store = outcome.storage[step.capability];
    const actual = Object.hasOwn(store, step.key) ? store[step.key] : null;
    if (actual !== step.expected) {
      return `Scenario ${step.capability} assertion failed.`;
    }
  }
  if (
    step.kind === "called" &&
    outcome.calls.some(({ method, url, body }) =>
        method === step.method && url === step.url &&
        (step.body === undefined || equalBytes(body, step.body))
      ) !== step.called
  ) {
    return "Scenario HTTP call assertion failed.";
  }
}

function equalBytes(actual: number[] | undefined, expected: number[]): boolean {
  return actual?.length === expected.length &&
    expected.every((byte, index) => byte === actual[index]);
}

function invokeContractError(
  spec: Spec,
  inputs: Inputs,
  outcome: StepOutcome | undefined,
): string | undefined {
  if (!checkContractGiven(spec, inputs)) {
    return "Scenario input violates a Given clause.";
  }
  if (!outcome || outcome.error) {
    return outcome?.error ?? "Scenario did not return a result.";
  }
  if (outcome.value !== undefined) {
    return checkContractReturns(spec, inputs, outcome.value);
  }
}

export function checkScenarios(
  spec: Spec,
  results: StepOutcome[][],
): { checked: number; failure?: Diagnostic } {
  for (const [scenarioIndex, scenario] of spec.scenarios.entries()) {
    const outcomes = results[scenarioIndex];
    let inputs: Inputs = {};
    for (const [index, step] of scenario.steps.entries()) {
      const outcome = outcomes?.[index];
      let message: string | undefined;
      if (step.kind === "invoke") {
        inputs = positionalInputs(spec.signature, step.args);
        message = invokeContractError(spec, inputs, outcome);
      } else {
        message = assertionError(step, outcome);
      }
      if (!message) continue;
      return {
        checked: scenarioIndex,
        failure: {
          stage: "scenario",
          severity: "error",
          line: step.line,
          message: `${scenario.title}. ${message}`,
          witness: {
            kind: "scenario",
            seed: scenario.seed,
            inputs,
            actual: outcome?.value,
            expected: step.kind === "returns" || step.kind === "contains"
              ? step.expected
              : undefined,
          },
        },
      };
    }
  }
  return { checked: spec.scenarios.length };
}
