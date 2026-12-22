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
  Scenario,
  ScenarioStep,
  Spec,
  SpecDocument,
  Value,
} from "./model.ts";
import {
  checkSimulation,
  type ModeledFault,
  simulationRuns,
  type StepOutcome,
} from "./simulation.ts";
import { scenarioCode } from "./virtual-host.ts";
import { checkEffectVacuity } from "./vacuity.ts";

export interface EffectResult {
  identities: string[];
  scenarios: number;
  sequences: number;
  simulations: number;
  stubChecked: number;
  stubRefuted: number;
  uncheckedExports: number;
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
    stubChecked: 0,
    stubRefuted: 0,
    uncheckedExports: 0,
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
  for (const mod of modules) {
    const vac = checkEffectVacuity(mod);
    result.stubChecked += vac.checked;
    result.stubRefuted += vac.refuted;
    result.uncheckedExports += vac.unchecked;
    if (vac.failure) {
      result.failure = vac.failure;
      return result;
    }
  }
  return result;
}

function equalBytes(actual: number[] | undefined, expected: number[]): boolean {
  return actual?.length === expected.length &&
    expected.every((byte, index) => byte === actual[index]);
}

function matchesFault(fault: ModeledFault, expected: string): boolean {
  return fault.code === expected || fault.name === expected ||
    fault.message === expected;
}

function faultLabel(fault: ModeledFault): string {
  return fault.code ??
    (fault.name && fault.name !== "Error" ? fault.name : undefined) ??
    (fault.message || fault.raw);
}

interface AssertionFailure {
  message: string;
  actual?: Value;
  expected?: Value;
}

function httpAssertionError(
  step: Extract<ScenarioStep, { kind: "called" | "calledCount" }>,
  outcome: StepOutcome,
): AssertionFailure | undefined {
  if (step.kind === "calledCount") {
    if (step.lastCall && !outcome.hasInvoked) {
      return {
        message:
          "Scenario HTTP last-call assertion requires a prior function invocation.",
      };
    }
    const source = step.lastCall ? (outcome.lastCalls ?? []) : outcome.calls;
    const count = source.filter(({ method, url }) =>
      method === step.method && url === step.url
    ).length;
    return count === step.count ? undefined : {
      message:
        `Expected ${step.method} ${step.url} to be called ${step.count} time(s)${
          step.lastCall ? " in last call" : ""
        }, got ${count}.`,
      actual: count,
      expected: step.count,
    };
  }
  const matched = outcome.calls.some(({ method, url, body }) =>
    method === step.method && url === step.url &&
    (step.body === undefined || equalBytes(body, step.body))
  );
  return matched === step.called
    ? undefined
    : { message: "Scenario HTTP call assertion failed." };
}

function stateAssertionError(
  step: Extract<ScenarioStep, { kind: "stdout" | "stderr" | "store" }>,
  outcome: StepOutcome,
): AssertionFailure | undefined {
  if (step.kind === "stdout" || step.kind === "stderr") {
    const stream = step.kind === "stderr"
      ? (outcome.stderr ?? "")
      : outcome.stdout;
    const ok = step.contains
      ? stream.includes(step.expected)
      : stream === step.expected;
    return ok ? undefined : {
      message: `Scenario ${step.kind} assertion failed.`,
      actual: stream,
      expected: step.expected,
    };
  }
  const store = outcome.storage[step.capability];
  const actual = Object.hasOwn(store, step.key) ? store[step.key] : null;
  return actual === step.expected ? undefined : {
    message: `Scenario ${step.capability} assertion failed.`,
    actual,
    expected: step.expected,
  };
}

function assertionError(
  step: ScenarioStep,
  outcome: StepOutcome | undefined,
  settledFault: ModeledFault | undefined,
): AssertionFailure | undefined {
  if (step.kind === "fixture" || step.kind === "advance") return undefined;
  if (!outcome || outcome.error) {
    return { message: outcome?.error ?? "Scenario did not return a result." };
  }
  if (step.kind === "returns") {
    if (settledFault) {
      return { message: "Faulted invocation has no return value." };
    }
    return outcome.value !== undefined && equals(outcome.value, step.expected)
      ? undefined
      : {
        message: "Scenario return value does not match.",
        actual: outcome.value,
        expected: step.expected,
      };
  }
  if (step.kind === "contains") {
    if (settledFault) {
      return { message: "Faulted invocation has no return value." };
    }
    return typeof outcome.value === "string" &&
        outcome.value.includes(step.expected)
      ? undefined
      : {
        message: "Scenario return value does not contain the expected text.",
        actual: outcome.value,
        expected: step.expected,
      };
  }
  if (
    step.kind === "stdout" || step.kind === "stderr" || step.kind === "store"
  ) {
    return stateAssertionError(step, outcome);
  }
  if (step.kind === "called" || step.kind === "calledCount") {
    return httpAssertionError(step, outcome);
  }
  return undefined;
}

function scenarioDiagnostic(
  scenario: Scenario,
  line: number,
  inputs: Inputs,
  issue: AssertionFailure,
): Diagnostic {
  return {
    stage: "scenario",
    severity: "error",
    line,
    message: `${scenario.title}. ${issue.message}`,
    witness: {
      kind: "scenario",
      seed: scenario.seed,
      inputs,
      actual: issue.actual,
      expected: issue.expected,
    },
  };
}

function checkOneScenario(
  spec: Spec,
  scenario: Scenario,
  outcomes: StepOutcome[] | undefined,
): Diagnostic | undefined {
  let inputs: Inputs = {};
  let pending:
    | { line: number; inputs: Inputs; fault: ModeledFault }
    | undefined;
  let settled: ModeledFault | undefined;
  for (const [index, step] of scenario.steps.entries()) {
    const outcome = outcomes?.[index];
    if (step.kind === "invoke") {
      if (pending) {
        return scenarioDiagnostic(scenario, pending.line, pending.inputs, {
          message: `Unexpected invocation failure: ${pending.fault.raw}`,
          actual: faultLabel(pending.fault),
        });
      }
      inputs = positionalInputs(spec.signature, step.args);
      if (!checkContractGiven(spec, inputs)) {
        return scenarioDiagnostic(scenario, step.line, inputs, {
          message: "Scenario input violates a Given clause.",
        });
      }
      if (!outcome || outcome.error) {
        return scenarioDiagnostic(scenario, step.line, inputs, {
          message: outcome?.error ?? "Scenario did not return a result.",
        });
      }
      settled = undefined;
      if (outcome.fault) {
        pending = { line: step.line, inputs, fault: outcome.fault };
        continue;
      }
      if (outcome.value !== undefined) {
        const err = checkContractReturns(spec, inputs, outcome.value);
        if (err) {
          return scenarioDiagnostic(scenario, step.line, inputs, {
            message: err,
            actual: outcome.value,
          });
        }
      }
      continue;
    }
    if (step.kind === "failsWith") {
      if (!pending) {
        return scenarioDiagnostic(scenario, step.line, inputs, {
          message: settled
            ? "Invocation failure was already settled."
            : `Expected invocation to fail with ${
              JSON.stringify(step.fault)
            }, but it returned normally.`,
          actual: outcome?.value,
          expected: step.fault,
        });
      }
      if (!matchesFault(pending.fault, step.fault)) {
        return scenarioDiagnostic(scenario, step.line, inputs, {
          message: `Expected invocation to fail with ${
            JSON.stringify(step.fault)
          }, got ${JSON.stringify(faultLabel(pending.fault))}.`,
          actual: faultLabel(pending.fault),
          expected: step.fault,
        });
      }
      settled = pending.fault;
      pending = undefined;
      continue;
    }
    if (pending) {
      return scenarioDiagnostic(scenario, pending.line, pending.inputs, {
        message: `Unexpected invocation failure: ${pending.fault.raw}`,
        actual: faultLabel(pending.fault),
      });
    }
    const issue = assertionError(step, outcome, settled);
    if (issue) return scenarioDiagnostic(scenario, step.line, inputs, issue);
  }
  if (pending) {
    return scenarioDiagnostic(scenario, pending.line, pending.inputs, {
      message: `Unexpected invocation failure: ${pending.fault.raw}`,
      actual: faultLabel(pending.fault),
    });
  }
}

export function checkScenarios(
  spec: Spec,
  results: StepOutcome[][],
): { checked: number; failure?: Diagnostic } {
  for (const [scenarioIndex, scenario] of spec.scenarios.entries()) {
    const failure = checkOneScenario(spec, scenario, results[scenarioIndex]);
    if (failure) return { checked: scenarioIndex, failure };
  }
  return { checked: spec.scenarios.length };
}
