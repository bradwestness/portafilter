import { evaluate } from "./condition.ts";
import {
  checkContractGiven,
  checkContractReturns,
  positionalInputs,
} from "./effect-sequence.ts";
import type {
  Diagnostic,
  RawReplaySeed,
  Scenario,
  Simulation,
  Spec,
  Value,
} from "./model.ts";
import { VerificationError } from "./model.ts";

// The Deno runtime provides rawJSON before its default TypeScript library.
const json = JSON as JSON & { rawJSON(text: string): RawReplaySeed };

export type VirtualRun =
  & Pick<
    Scenario,
    "clock" | "fixtures" | "steps"
  >
  & { seed: number | bigint };

export interface StepOutcome {
  value?: Value;
  calls: { method: string; url: string; body?: number[] }[];
  stdout: string;
  storage: Record<"db" | "fs", Record<string, string>>;
  clock: number;
  error?: string;
}

interface SeedPlan {
  run: VirtualRun;
  simulation: Simulation;
  seed: bigint;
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
      seed: simulation.start,
      fixtures: simulation.fixtures,
      steps: simulation.properties.map(({ args, line }) => ({
        kind: "invoke",
        args,
        line,
      })),
    };
    const first = plans.length;
    for (let index = 0; index < simulation.seeds; index++) {
      const seed = simulation.start + BigInt(index);
      plans.push({ run: { ...run, seed }, simulation, seed });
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
      seed: plan.seed > BigInt(Number.MAX_SAFE_INTEGER)
        ? json.rawJSON(String(plan.seed))
        : Number(plan.seed),
      inputs: property
        ? Object.fromEntries(
          property.args.map((
            value,
            index,
          ) => [
            spec.signature.parameters[index]?.name ?? String(index),
            value,
          ]),
        )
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
    const inputs = positionalInputs(spec.signature, property.args);
    if (!checkContractGiven(spec, inputs)) {
      return failed(
        spec,
        plan,
        "Simulation input violates a Given clause.",
        index,
      );
    }
    const outcome = outcomes[index];
    if (!outcome || outcome.error || outcome.value === undefined) {
      return failed(
        spec,
        plan,
        outcome?.error ?? "Simulation property failed.",
        index,
        outcome?.value,
      );
    }
    try {
      const contractErr = checkContractReturns(spec, inputs, outcome.value);
      if (contractErr) {
        return failed(spec, plan, contractErr, index, outcome.value);
      }
      if (!evaluate(property.condition, {}, outcome.value)) {
        return failed(
          spec,
          plan,
          "Simulation property failed.",
          index,
          outcome.value,
        );
      }
    } catch (error) {
      if (!(error instanceof VerificationError)) throw error;
      return failed(spec, plan, error.message, index, outcome.value);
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
