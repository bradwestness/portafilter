import { scenarioCode } from "./virtual-host.ts";
import {
  checkSimulation,
  simulationRuns,
  type StepOutcome,
} from "./simulation.ts";
import { loadScenarioImplementation } from "./compiler.ts";
import { signatureKey } from "./domain.ts";
import {
  checkSnapshot,
  equals,
  executeRunner,
  prepareRunner,
} from "./examples.ts";
import type { Capability, Diagnostic, ScenarioStep, Spec } from "./model.ts";
import { VerificationError } from "./model.ts";
import { modulePaths, regularPath } from "./workspace.ts";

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
  const { artifact, parent, basename } = modulePaths(path);
  if (
    spec.given.length ||
    spec.contracts.length || spec.examples.length || spec.cases.length ||
    spec.fuzz.length || spec.machine || spec.topology
  ) {
    throw new VerificationError(
      "capabilities",
      "Scenarios and simulations require a module with executable host checks.",
    );
  }
  const directory = await Deno.realPath(parent || ".");
  const resolved = `${directory}/${basename}`;
  if (!await regularPath(resolved)) {
    throw new VerificationError(
      "dependencies",
      `Expected a regular paired file at ${artifact}.`,
    );
  }
  const moduleFile = artifact.endsWith(".js")
    ? "implementation.js"
    : "implementation.ts";
  const snapshot = `${temp}/${moduleFile}`;
  await Deno.writeTextFile(snapshot, await Deno.readTextFile(resolved));
  const { exports, extraExports } = await loadScenarioImplementation(
    temp,
    snapshot,
  );
  await checkSnapshot(temp, snapshot);
  const primary =
    exports.find(({ signature }) => signature.name === spec.signature.name) ??
      exports[0];
  checkHostCapabilities(spec, primary?.capabilities ?? []);
  if (
    extraExports.length || exports.length !== 1 || !primary ||
    signatureKey(primary.signature) !== signatureKey(spec.signature)
  ) {
    throw new VerificationError(
      "export",
      "Behavior must declare every exported function with a matching signature.",
    );
  }

  let scenarios = 0;
  if (spec.scenarios.length) {
    const runner = await prepareRunner(
      temp,
      "scenarios",
      scenarioCode(spec, spec.scenarios, moduleFile),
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
    scenarioCode(spec, planned.map(({ run }) => run), moduleFile),
  );
  const result = checkSimulation(
    spec,
    planned,
    await executeRunner<StepOutcome[][]>(temp, runner),
  );
  return { scenarios, simulations: result.checked, failure: result.failure };
}

function checkHostCapabilities(spec: Spec, used: Capability[]): void {
  const fixtures = [...spec.scenarios, ...spec.simulations].flatMap((
    { fixtures },
  ) => fixtures);
  const requirements = new Set(used);
  for (const fixture of fixtures) {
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
  const missing = [...requirements].find((capability) =>
    !spec.permissions.includes(capability)
  );
  if (missing) {
    throw new VerificationError(
      "capabilities",
      `Virtual host use requires the ${missing} capability.`,
    );
  }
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

export function checkScenarios(
  spec: Spec,
  results: StepOutcome[][],
): { checked: number; failure?: Diagnostic } {
  for (const [scenarioIndex, scenario] of spec.scenarios.entries()) {
    const outcomes = results[scenarioIndex];
    let inputs = {};
    for (const [index, step] of scenario.steps.entries()) {
      if (step.kind === "invoke") {
        inputs = Object.fromEntries(
          step.args.map((
            value,
            index,
          ) => [
            spec.signature.parameters[index]?.name ?? String(index),
            value,
          ]),
        );
      }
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
