import { evaluate } from "./condition.ts";
import {
  checkContractGiven,
  checkContractReturns,
  positionalInputs,
} from "./effect-sequence.ts";
import type {
  Diagnostic,
  RawReplaySeed,
  Scalar,
  Scenario,
  ScenarioStep,
  Simulation,
  SimulationItem,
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

export interface ModeledFault {
  name?: string;
  code?: string;
  message: string;
  raw: string;
}

export interface StepOutcome {
  value?: Value;
  calls: { method: string; url: string; body?: number[] }[];
  lastCalls?: { method: string; url: string; body?: number[] }[];
  hasInvoked?: boolean;
  stdout: string;
  stderr?: string;
  storage: Record<"db" | "fs", Record<string, string>>;
  clock: number;
  error?: string;
  fault?: ModeledFault;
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
    const steps: ScenarioStep[] = [];
    for (const item of simulation.items) {
      if (item.kind === "let" || item.args !== undefined) {
        steps.push({
          kind: "invoke",
          args: item.kind === "let" ? item.args : item.args!,
          line: item.line,
        });
      }
    }
    const run: VirtualRun = {
      clock: simulation.clock,
      seed: simulation.start,
      fixtures: simulation.fixtures,
      steps,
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
  item?: SimulationItem,
  actual?: Value,
  env?: Readonly<Record<string, Scalar>>,
): Diagnostic {
  const args = item?.args;
  const inputs = args
    ? Object.fromEntries(
      args.map((value, index) => [
        spec.signature.parameters[index]?.name ?? String(index),
        value,
      ]),
    )
    : (env ? { ...env } : {});
  return {
    stage: "simulate",
    severity: "error",
    line: item?.line ?? plan.simulation.line,
    message,
    witness: {
      kind: "simulate",
      seed: plan.seed > BigInt(Number.MAX_SAFE_INTEGER)
        ? json.rawJSON(String(plan.seed))
        : Number(plan.seed),
      inputs,
      actual,
    },
  };
}

function bindValue(
  env: Record<string, Scalar>,
  name: string,
  value: Value,
): void {
  if (
    typeof value === "string" || typeof value === "number" ||
    typeof value === "boolean"
  ) {
    env[name] = value;
  } else if (
    value !== null && typeof value === "object" && !Array.isArray(value)
  ) {
    for (const [field, item] of Object.entries(value)) {
      env[`${name}.${field}`] = item;
    }
  }
}

function checkInvocation(
  spec: Spec,
  plan: SeedPlan,
  item: SimulationItem,
  args: readonly Scalar[],
  outcome: StepOutcome | undefined,
): { value?: Value; failure?: Diagnostic } {
  const inputs = positionalInputs(spec.signature, args);
  if (!checkContractGiven(spec, inputs)) {
    return {
      failure: failed(
        spec,
        plan,
        "Simulation input violates a Given clause.",
        item,
      ),
    };
  }
  if (
    !outcome || outcome.error || outcome.fault || outcome.value === undefined
  ) {
    return {
      failure: failed(
        spec,
        plan,
        outcome?.error ?? outcome?.fault?.raw ??
          "Simulation invocation failed.",
        item,
        outcome?.value,
      ),
    };
  }
  const contractErr = checkContractReturns(spec, inputs, outcome.value);
  if (contractErr) {
    return { failure: failed(spec, plan, contractErr, item, outcome.value) };
  }
  return { value: outcome.value };
}

function checkProperties(
  spec: Spec,
  plan: SeedPlan,
  outcomes: StepOutcome[],
): Diagnostic | undefined {
  const env: Record<string, Scalar> = {};
  let cursor = 0;
  for (const item of plan.simulation.items) {
    if (item.kind === "let") {
      const checked = checkInvocation(
        spec,
        plan,
        item,
        item.args,
        outcomes[cursor++],
      );
      if (checked.failure) return checked.failure;
      bindValue(env, item.name, checked.value ?? null);
      continue;
    }
    let result: Value | undefined;
    if (item.args !== undefined) {
      const checked = checkInvocation(
        spec,
        plan,
        item,
        item.args,
        outcomes[cursor++],
      );
      if (checked.failure) return checked.failure;
      result = checked.value;
    }
    try {
      if (!evaluate(item.condition, env, result)) {
        return failed(
          spec,
          plan,
          "Simulation property failed.",
          item,
          result,
          env,
        );
      }
    } catch (error) {
      if (!(error instanceof VerificationError)) throw error;
      return failed(spec, plan, error.message, item, result, env);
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
