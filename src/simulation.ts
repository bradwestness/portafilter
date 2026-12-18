import { evaluate } from "./condition.ts";
import type { Diagnostic, Scenario, Simulation, Spec, Value } from "./model.ts";
import { VerificationError } from "./model.ts";

export type VirtualRun = Pick<Scenario, "clock" | "fixtures" | "steps">;

export interface StepOutcome {
  value?: Value;
  calls: string[];
  error?: string;
}

interface SeedPlan {
  run: VirtualRun;
  simulation: Simulation;
  seed: number;
  replay?: number;
}

export function simulationRuns(simulations: Simulation[]): SeedPlan[] {
  if (simulations.reduce((total, item) => total + item.seeds, 0) > 10_000) {
    throw new VerificationError(
      "simulate",
      "A module may execute at most 10000 simulation seeds.",
    );
  }
  const plans: SeedPlan[] = [];
  for (const simulation of simulations) {
    const run: VirtualRun = {
      clock: simulation.clock,
      fixtures: simulation.fixtures,
      steps: simulation.properties.map(({ url, line }) => ({
        kind: "invoke",
        url,
        line,
      })),
    };
    const first = plans.length;
    for (let index = 0; index < simulation.seeds; index++) {
      plans.push({ run, simulation, seed: simulation.start + index });
    }
    plans.push({ run, simulation, seed: simulation.start, replay: first });
  }
  return plans;
}

function failed(
  spec: Spec,
  plan: SeedPlan,
  message: string,
  index?: number,
  actual?: Value,
): Diagnostic {
  const property = index === undefined
    ? undefined
    : plan.simulation.properties[index];
  return {
    stage: "simulate",
    severity: "error",
    line: property?.line ?? plan.simulation.line,
    message,
    witness: {
      kind: "simulate",
      seed: plan.seed,
      inputs: property
        ? { [spec.signature.parameters[0]?.name ?? "url"]: property.url }
        : {},
      actual,
    },
  };
}

function checkProperties(
  spec: Spec,
  plan: SeedPlan,
  outcomes: StepOutcome[],
): Diagnostic | undefined {
  for (const [index, property] of plan.simulation.properties.entries()) {
    const outcome = outcomes[index];
    if (
      !outcome || outcome.error || outcome.value === undefined ||
      !evaluate(property.condition, {}, outcome.value)
    ) {
      return failed(
        spec,
        plan,
        outcome?.error ?? "Simulation property failed.",
        index,
        outcome?.value,
      );
    }
  }
}

export function checkSimulation(
  spec: Spec,
  plans: SeedPlan[],
  results: StepOutcome[][],
): { checked: number; failure?: Diagnostic } {
  let checked = 0;
  for (const [index, plan] of plans.entries()) {
    const outcomes = results[index] ?? [];
    if (plan.replay !== undefined) {
      if (JSON.stringify(outcomes) !== JSON.stringify(results[plan.replay])) {
        return {
          checked,
          failure: failed(
            spec,
            plan,
            "Simulation replay was not deterministic.",
          ),
        };
      }
      continue;
    }
    const failure = checkProperties(spec, plan, outcomes);
    if (failure) return { checked, failure };
    checked++;
  }
  return { checked };
}
