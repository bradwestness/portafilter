import { checkScalarBudget } from "./budget.ts";
import { resolveCases } from "./cases.ts";
import {
  checkExamples,
  exampleRunner,
  executeRunner,
  prepareRunner,
} from "./examples.ts";
import { checkFuzz, fuzzInputs } from "./fuzz.ts";
import { loadGraph, type Unit } from "./graph.ts";
import {
  checkMachineTerminal,
  machineExamples,
  machineMatches,
} from "./machine.ts";
import {
  type Diagnostic,
  type Example,
  type SpecDocument,
  type Value,
  VerificationError,
} from "./model.ts";
import { prove } from "./proof.ts";
import { checkSequences } from "./sequence.ts";
import { checkScalarVacuity } from "./vacuity.ts";

export interface ScalarResult {
  specsChecked: number;
  proofsProved: number;
  examplesChecked: number;
  stateMachinesVerified: number;
  fuzzRuns: number;
  sequencesChecked: number;
  stubChecked: number;
  stubRefuted: number;
  uncheckedExports: number;
  identities: string[];
  failure?: Diagnostic;
}

async function proveUnit(
  unit: Unit,
  result: ScalarResult,
): Promise<Diagnostic | undefined> {
  const own = await prove(unit);
  result.proofsProved += own.proved;
  if (own.failure) return own.failure;

  const proofs = [
    ...unit.refinements.map((spec) => ({ unit, spec })),
    ...unit.bindingProofs,
  ];
  for (const proof of proofs) {
    const refined = await prove({ ...proof.unit, spec: proof.spec });
    result.proofsProved += refined.proved;
    if (refined.failure) {
      return {
        ...refined.failure,
        target: proof.spec.signature.name,
        message: `Interface refinement failed. ${refined.failure.message}`,
      };
    }
  }
}

async function verifyUnit(
  temp: string,
  unit: Unit,
  index: number,
  result: ScalarResult,
): Promise<{
  examples: Example[];
  fuzz: ReturnType<typeof fuzzInputs>;
  failure?: Diagnostic;
}> {
  const scenarios = machineExamples(unit);
  const fuzz = fuzzInputs(unit.spec.fuzz);
  const examples = [
    ...unit.spec.examples,
    ...await resolveCases(unit.path, unit.spec.cases),
  ];
  const expectedTotal = examples.length + scenarios.length + fuzz.length;
  const actual = expectedTotal
    ? await executeRunner<Value[]>(
      temp,
      await prepareRunner(
        temp,
        `checks-${index}`,
        exampleRunner(unit.spec.signature.name, unit.runnerModule, [
          ...examples,
          ...scenarios,
          ...fuzz,
        ]),
      ),
    )
    : [];
  if (actual.length !== expectedTotal) {
    throw new VerificationError(
      "scenario",
      `Expected ${expectedTotal} concrete check outputs, received ${actual.length}.`,
    );
  }
  const examplesResult = checkExamples(
    unit.spec,
    examples,
    actual.slice(0, examples.length),
    "example",
  );
  result.examplesChecked += examplesResult.checked;
  if (examplesResult.failure) {
    return { examples, fuzz, failure: examplesResult.failure };
  }
  if (scenarios.length) {
    const machine = checkExamples(
      unit.spec,
      scenarios,
      actual.slice(examples.length, examples.length + scenarios.length),
      "fsm",
      machineMatches,
    );
    if (machine.failure) return { examples, fuzz, failure: machine.failure };
    const terminal = await checkMachineTerminal(temp, index, unit);
    if (terminal) return { examples, fuzz, failure: terminal };
    result.stateMachinesVerified++;
  }
  if (fuzz.length) {
    const fuzzResult = checkFuzz(
      unit.spec.signature,
      unit.spec.given,
      fuzz,
      actual.slice(examples.length + scenarios.length),
    );
    result.fuzzRuns += fuzzResult.checked;
    return { examples, fuzz, failure: fuzzResult.failure };
  }
  return { examples, fuzz };
}

export async function runScalarGraph(
  temp: string,
  path: string,
  document: SpecDocument,
  checked: ReadonlySet<string>,
  reports: ReadonlyMap<string, unknown>,
  activate: (unit: Unit) => void,
): Promise<ScalarResult> {
  const units = (await loadGraph(path, temp, document, undefined, reports))
    .filter((unit) => !checked.has(unit.identity));
  const result: ScalarResult = {
    specsChecked: new Set(units.map(({ path }) => path)).size,
    proofsProved: 0,
    examplesChecked: 0,
    stateMachinesVerified: 0,
    fuzzRuns: 0,
    sequencesChecked: 0,
    stubChecked: 0,
    stubRefuted: 0,
    uncheckedExports: 0,
    identities: [...new Set(units.map(({ identity }) => identity))],
  };
  for (const unit of units) {
    activate(unit);
    const failure = await proveUnit(unit, result);
    if (failure) {
      result.failure = {
        ...failure,
        spec: unit.path,
        target: failure.target ?? unit.spec.signature.name,
      };
      return result;
    }
  }
  for (const unit of units) {
    activate(unit);
    const budgetFailure = checkScalarBudget(unit);
    if (budgetFailure) {
      result.failure = {
        ...budgetFailure,
        spec: unit.path,
        target: budgetFailure.target ?? unit.spec.signature.name,
      };
      return result;
    }
  }
  const concrete = new Map<
    Unit,
    { examples: Example[]; fuzz: ReturnType<typeof fuzzInputs> }
  >();
  for (const [index, unit] of units.entries()) {
    activate(unit);
    const outcome = await verifyUnit(temp, unit, index, result);
    concrete.set(unit, { examples: outcome.examples, fuzz: outcome.fuzz });
    if (outcome.failure) {
      result.failure = {
        ...outcome.failure,
        spec: unit.path,
        target: outcome.failure.target ?? unit.spec.signature.name,
      };
      return result;
    }
    if (units[index + 1]?.path === unit.path) continue;
    const sequence = await checkSequences(temp, index, unit);
    if (sequence.failure) {
      result.failure = { ...sequence.failure, spec: unit.path };
      return result;
    }
    result.sequencesChecked += sequence.checked;
  }
  for (const unit of units) {
    activate(unit);
    const data = concrete.get(unit) ?? { examples: [], fuzz: [] };
    const vac = await checkScalarVacuity(unit, data.examples, data.fuzz);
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
