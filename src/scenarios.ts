import {
  checkSimulation,
  simulationRuns,
  type StepOutcome,
  type VirtualRun,
} from "./simulation.ts";
import { loadScenarioImplementation } from "./compiler.ts";
import { signatureKey } from "./domain.ts";
import { equals, executeRunner, prepareRunner } from "./examples.ts";
import type { Diagnostic, ScenarioStep, Spec } from "./model.ts";
import { VerificationError } from "./model.ts";
import { modulePaths } from "./workspace.ts";

const VIRTUAL_HOST = `
const results = [];
for (const scenario of cases) {
  const queue = [...scenario.fixtures];
  const calls: string[] = [];
  const steps = [];
  let value: unknown;
  let clock = scenario.clock;
  const request = async (input: string): Promise<Response> => {
    const url = new URL(input).href;
    calls.push(url);
    const index = queue.findIndex((fixture) => fixture.url === url);
    if (index < 0) throw new Error("Unexpected GET " + url);
    const fixture = queue.splice(index, 1)[0];
    if (fixture.kind === "timeout") throw new DOMException("Virtual GET timed out", "TimeoutError");
    return new Response([204, 205, 304].includes(fixture.status) ? null : fixture.body, { status: fixture.status });
  };
  for (const step of scenario.steps) {
    try {
      if (step.kind === "advance") {
        clock += step.milliseconds;
        if (!Number.isSafeInteger(clock)) throw new Error("Virtual clock exceeds the safe integer range.");
      }
      if (step.kind === "invoke") value = await runCase(step.url, request, () => clock);
      steps.push({ value, calls: [...calls] });
    } catch (error) {
      steps.push({ error: String(error), calls: [...calls] });
      break;
    }
  }
  results.push(steps);
}
console.log(JSON.stringify(results));
`;

function scenarioCode(name: string, plans: VirtualRun[]): string {
  const types = [
    "type Fixture = { kind: 'response'; url: string; status: number; body: string } | { kind: 'timeout'; url: string };",
    "type Step = { kind: 'invoke'; url: string } | { kind: 'advance'; milliseconds: number } | { kind: 'assert' };",
    "const cases: { fixtures: Fixture[]; clock: number; steps: Step[] }[] = ",
  ];
  const cases = plans.map(({ fixtures, steps, clock }) => ({
    fixtures,
    clock,
    steps: steps.map((step) =>
      step.kind === "invoke"
        ? { kind: step.kind, url: step.url }
        : step.kind === "advance"
        ? { kind: step.kind, milliseconds: step.milliseconds }
        : { kind: "assert" }
    ),
  }));
  return `import { ${name} as runCase } from "./implementation.ts";\n` +
    types.join("\n") + JSON.stringify(cases) + ";\n" + VIRTUAL_HOST;
}

interface EffectResult {
  scenarios: number;
  simulations: number;
  failure?: Diagnostic;
}

export async function runEffects(
  temp: string,
  path: string,
  spec: Spec,
): Promise<EffectResult> {
  const { artifact } = modulePaths(path);
  if (
    !artifact.endsWith(".ts") || spec.permissions.length !== 4 ||
    spec.given.length ||
    spec.contracts.length || spec.examples.length || spec.cases.length ||
    spec.fuzz.length || spec.machine || spec.topology
  ) {
    throw new VerificationError(
      "capabilities",
      "Scenarios and simulations require a TypeScript effect module with alloc, async, http, and clock.",
    );
  }
  const snapshot = `${temp}/implementation.ts`;
  await Deno.writeTextFile(snapshot, await Deno.readTextFile(artifact));
  const signature = await loadScenarioImplementation(temp, snapshot);
  if (signatureKey(signature) !== signatureKey(spec.signature)) {
    throw new VerificationError(
      "check",
      "The scenario signature must match the async export.",
    );
  }

  let scenarios = 0;
  if (spec.scenarios.length) {
    const runner = await prepareRunner(
      temp,
      "scenarios",
      scenarioCode(spec.signature.name, spec.scenarios),
    );
    const result = checkScenarios(
      spec,
      await executeRunner<StepOutcome[][]>(temp, runner),
    );
    scenarios = result.checked;
    if (result.failure) {
      return { scenarios, simulations: 0, failure: result.failure };
    }
  }
  if (!spec.simulations.length) return { scenarios, simulations: 0 };
  const planned = simulationRuns(spec.simulations);
  const runner = await prepareRunner(
    temp,
    "simulation",
    scenarioCode(spec.signature.name, planned.map(({ run }) => run)),
  );
  const result = checkSimulation(
    spec,
    planned,
    await executeRunner<StepOutcome[][]>(temp, runner),
  );
  return { scenarios, simulations: result.checked, failure: result.failure };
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
    step.kind === "called" && outcome.calls.includes(step.url) !== step.called
  ) {
    return "Scenario HTTP call assertion failed.";
  }
}

export function checkScenarios(
  spec: Spec,
  results: StepOutcome[][],
): { checked: number; failure?: Diagnostic } {
  for (const [scenarioIndex, scenario] of spec.scenarios.entries()) {
    const outcomes = results[scenarioIndex];
    let url: string | undefined;
    for (const [index, step] of scenario.steps.entries()) {
      if (step.kind === "invoke") url = step.url;
      const outcome = outcomes?.[index];
      const message = assertionError(step, outcome);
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
            inputs: url
              ? { [spec.signature.parameters[0]?.name ?? "url"]: url }
              : {},
            actual: outcome?.value,
            expected: step.kind === "returns" ? step.expected : undefined,
          },
        },
      };
    }
  }
  return { checked: spec.scenarios.length };
}
