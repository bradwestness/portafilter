import { checkIntegerBudget } from "../budget.ts";
import { type IntegerUnit, loadIntegerGraph } from "./graph.ts";
import { callEncoder } from "./calls.ts";
import { readFixtureBytes } from "../cases.ts";
import { isArray } from "./arrays.ts";
import { isBytes } from "./bytes.ts";
import { checkFuzzInputs, checkIntegerFuzz, fuzzRuns } from "./fuzz.ts";
import { checkIntegerScenarios } from "./scenario.ts";
import { checkIntegerSequences } from "./sequence.ts";
import { checkIntegerSimulations } from "./simulate.ts";
import { executeRunner, prepareRunner } from "../examples.ts";
import {
  type Diagnostic,
  type Spec,
  type SpecDocument,
  VerificationError,
} from "../model.ts";
import { decodeValue, evaluateInteger } from "./evaluate.ts";
import type {
  IntegerCell,
  IntegerExample,
  IntegerValue,
  RecordShapes,
} from "./expression.ts";
import type { Invariants } from "./records.ts";
import { proveInteger, widthOf } from "./proof.ts";
import {
  exampleValue,
  flattened,
  generate,
  matchExample,
  valid,
  witnessInput,
} from "./values.ts";
import { checkIntegerVacuity } from "../vacuity.ts";

export { exampleValue, flattened, generate, matchExample, valid, witnessInput };

interface ResolvedExample extends Omit<IntegerExample, "args" | "expected"> {
  args: IntegerValue[];
  expected: IntegerValue;
}

function fileCell(value: IntegerCell): value is { fixturePath: [string] } {
  return value !== null && typeof value === "object" &&
    "fixturePath" in value &&
    Array.isArray(value.fixturePath);
}

async function resolveExample(
  path: string,
  row: IntegerExample,
): Promise<ResolvedExample> {
  const resolve = async (value: IntegerCell): Promise<IntegerValue> =>
    fileCell(value)
      ? {
        bytes: [
          ...await readFixtureBytes(path, value.fixturePath[0], row.line),
        ],
      }
      : value;
  return {
    ...row,
    args: await Promise.all(row.args.map(resolve)),
    expected: await resolve(row.expected),
  };
}

interface Result {
  identities: string[];
  examples: number;
  fuzz: number;
  sequences: number;
  simulations: number;
  proved: number;
  stubChecked: number;
  stubRefuted: number;
  uncheckedExports: number;
  failure?: Diagnostic;
}

async function proveUnits(
  units: readonly IntegerUnit[],
  result: Result,
): Promise<Diagnostic | undefined> {
  for (const unit of units) {
    const proofs = [
      { unit, spec: unit.spec },
      ...unit.overlays.map((spec) => ({ unit, spec })),
      ...unit.bindingProofs,
    ];
    for (const { unit: target, spec } of proofs) {
      try {
        const proof = await proveInteger(
          spec,
          target.fn,
          target.records,
          target.constraints,
          target.spec.overflow,
          callEncoder(target),
        );
        result.proved += proof.proved;
        if (proof.failure) {
          return {
            ...proof.failure,
            spec: unit.path,
            target: target.fn.signature.name,
            message: spec === target.spec
              ? proof.failure.message
              : "Interface refinement failed. " + proof.failure.message,
          };
        }
      } catch (error) {
        throw error instanceof VerificationError
          ? error.inSpec(unit.path)
          : error;
      }
    }
  }
}

export async function verifyIntegers(
  temp: string,
  path: string,
  document: SpecDocument,
  checked: ReadonlySet<string>,
  reports?: ReadonlyMap<string, unknown>,
): Promise<Result> {
  const units = (await loadIntegerGraph(temp, path, document, reports)).filter((
    { identity },
  ) => !checked.has(identity));
  const result: Result = {
    identities: [...new Set(units.map(({ identity }) => identity))],
    examples: 0,
    fuzz: 0,
    sequences: 0,
    simulations: 0,
    proved: 0,
    stubChecked: 0,
    stubRefuted: 0,
    uncheckedExports: 0,
  };
  const proofFailure = await proveUnits(units, result);
  if (proofFailure) {
    result.failure = proofFailure;
    return result;
  }
  for (const unit of units) {
    const budgetFailure = checkIntegerBudget(unit);
    if (budgetFailure) {
      result.failure = {
        ...budgetFailure,
        spec: unit.path,
        target: unit.fn.signature.name,
      };
      return result;
    }
  }
  const expectedByUnit = new Map<IntegerUnit, IntegerValue[]>();
  for (const [index, unit] of units.entries()) {
    try {
      const concrete = await runConcrete(temp, index, unit, result);
      expectedByUnit.set(unit, concrete.resolvedExpected);
      if (concrete.failure) {
        result.failure = {
          ...concrete.failure,
          spec: unit.path,
          target: unit.fn.signature.name,
        };
        return result;
      }
      if (units[index + 1]?.path === unit.path) continue;
      const sequence = await checkIntegerSequences(temp, index, unit);
      if (sequence.failure) {
        result.failure = { ...sequence.failure, spec: unit.path };
        return result;
      }
      result.sequences += sequence.checked;
    } catch (error) {
      throw error instanceof VerificationError
        ? error.inSpec(unit.path)
        : error;
    }
  }
  for (const [index, unit] of units.entries()) {
    try {
      const sim = await checkIntegerSimulations(temp, index, unit);
      result.simulations += sim.simulations;
      if (sim.failure) {
        result.failure = {
          ...sim.failure,
          spec: unit.path,
          target: unit.fn.signature.name,
        };
        return result;
      }
    } catch (error) {
      throw error instanceof VerificationError
        ? error.inSpec(unit.path)
        : error;
    }
  }
  for (const unit of units) {
    const vac = await checkIntegerVacuity(
      unit,
      expectedByUnit.get(unit) ?? [],
    );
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

async function runConcrete(
  temp: string,
  index: number,
  unit: IntegerUnit,
  report: Result,
): Promise<{ resolvedExpected: IntegerValue[]; failure?: Diagnostic }> {
  const { spec, path, records, constraints, runnerModule } = unit;
  const examples = await checkExamples(
    temp,
    index,
    spec,
    path,
    records,
    constraints,
    runnerModule,
  );
  report.examples += examples.examples;
  if (examples.failure) {
    return {
      resolvedExpected: examples.resolvedExpected,
      failure: examples.failure,
    };
  }

  const scenario = await checkIntegerScenarios(temp, index, unit);
  if (scenario.failure) {
    return {
      resolvedExpected: examples.resolvedExpected,
      failure: scenario.failure,
    };
  }

  const runs = fuzzRuns(spec.integers?.fuzz ?? []);
  if (!runs.length) return { resolvedExpected: examples.resolvedExpected };
  const width = widthOf(spec, records);
  const badInput = checkFuzzInputs(spec, width, runs);
  if (badInput) {
    return { resolvedExpected: examples.resolvedExpected, failure: badInput };
  }
  const outputs = await executeInputs(
    temp,
    `integer-fuzz-${index}`,
    spec,
    runnerModule,
    runs.map(({ args }) => args),
  );
  if (outputs.length !== runs.length) {
    throw new VerificationError(
      "scenario",
      `Expected ${runs.length} fuzz outputs, received ${outputs.length}.`,
    );
  }
  const fuzz = checkIntegerFuzz(spec, width, runs, outputs);
  report.fuzz += fuzz.fuzz;
  return { resolvedExpected: examples.resolvedExpected, failure: fuzz.failure };
}

function exampleInput(
  spec: Spec,
  row: ResolvedExample,
  records: RecordShapes,
): Record<string, IntegerValue> {
  const entries = spec.signature.parameters.map(({ name, type }, index) => {
    const value = row.args[index];
    if (!valid(value, type, records) || value === undefined) {
      throw new VerificationError(
        "scenario",
        `Invalid portable example value for ${name}.`,
        row.line,
      );
    }
    return [name, value] as const;
  });
  if (!valid(row.expected, spec.signature.returns, records)) {
    throw new VerificationError(
      "scenario",
      "Invalid portable example return value.",
      row.line,
    );
  }
  return Object.fromEntries(entries);
}

export function satisfiesInvariant(
  spec: Spec,
  width: number,
  constraints: Invariants,
  inputs: Record<string, IntegerValue>,
): boolean {
  return spec.signature.parameters.every(({ name, type }) => {
    const rules = constraints.get(type) ?? [];
    const value = inputs[name];
    if (
      value === null || typeof value !== "object" || isBytes(value) ||
      isArray(value)
    ) {
      return rules.length === 0;
    }
    const terms = new Map(
      Object.entries(value).map(([field, scalar]) => [
        field,
        decodeValue(scalar),
      ]),
    );
    return rules.every(({ expression }) =>
      evaluateInteger(expression, terms, spec.overflow, width) === true
    );
  });
}

async function checkExamples(
  temp: string,
  index: number,
  spec: Spec,
  path: string,
  records: RecordShapes,
  constraints: Invariants,
  runnerModule: string,
): Promise<{
  examples: number;
  resolvedExpected: IntegerValue[];
  failure?: Diagnostic;
}> {
  const plan = spec.integers;
  const examples = await Promise.all(
    (plan?.examples ?? []).map((row) => resolveExample(path, row)),
  );
  const resolvedExpected = examples.map((row) => row.expected);
  if (!examples.length) return { examples: 0, resolvedExpected };
  const inputs = examples.map((row) => exampleInput(spec, row, records));
  const width = widthOf(spec, records);
  for (const [rowIdx, row] of examples.entries()) {
    const input = inputs[rowIdx] ?? {};
    if (!satisfiesInvariant(spec, width, constraints, input)) {
      return {
        examples: rowIdx,
        resolvedExpected,
        failure: exampleFailure(
          row,
          input,
          undefined,
          "Example input violates a record invariant.",
        ),
      };
    }
    const names = new Map(
      flattened(input).map(([name, value]) => [name, decodeValue(value)]),
    );
    if (
      plan?.requires.some(({ condition }) =>
        evaluateInteger(condition, names, spec.overflow, width) !== true
      )
    ) {
      return {
        examples: rowIdx,
        resolvedExpected,
        failure: exampleFailure(
          row,
          inputs[rowIdx] ?? {},
          undefined,
          "Example input violates a Given clause.",
        ),
      };
    }
  }
  const outputs = await executeInputs(
    temp,
    `integer-example-${index}`,
    spec,
    runnerModule,
    examples.map(({ args }) => args),
  );
  if (outputs.length !== examples.length) {
    throw new VerificationError(
      "scenario",
      `Expected ${examples.length} example outputs, received ${outputs.length}.`,
    );
  }
  for (const [rowIdx, row] of examples.entries()) {
    const actual = outputs[rowIdx];
    if (actual === undefined || !matchExample(actual, row.expected)) {
      return {
        examples: rowIdx,
        resolvedExpected,
        failure: exampleFailure(
          row,
          inputs[rowIdx] ?? {},
          outputs[rowIdx],
          "Integer example return value does not match.",
        ),
      };
    }
  }
  return { examples: examples.length, resolvedExpected };
}

export async function executeInputs(
  temp: string,
  name: string,
  spec: Spec,
  runnerModule: string,
  inputs: IntegerValue[][],
): Promise<IntegerValue[]> {
  const code = [
    `import { ${spec.signature.name} as invoke } from ${
      JSON.stringify("./modules/" + runnerModule)
    };`,
    `const encode = (v: unknown): unknown => v === undefined ? null : typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? { bytes: [...v] } : Array.isArray(v) ? { array: v.map((item) => typeof item === "bigint" ? String(item) : item) } : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, val]) => [k, encode(val)])) : v;`,
    `const outputs = [${
      inputs.map((args) => `encode(invoke(${args.map(generate).join(", ")}))`)
        .join(", ")
    }];`,
    "console.log(JSON.stringify(outputs));",
  ].join("\n");
  return await executeRunner<IntegerValue[]>(
    temp,
    await prepareRunner(temp, name, code),
  );
}

function exampleFailure(
  row: ResolvedExample,
  inputs: Record<string, IntegerValue>,
  actual: IntegerValue | undefined,
  message: string,
): Diagnostic {
  return {
    severity: "error",
    stage: "scenario",
    line: row.line,
    message,
    witness: {
      kind: "example",
      seed: row.seed ?? 0,
      inputs: Object.fromEntries(
        flattened(inputs).map(([name, value]) => [name, witnessInput(value)]),
      ),
      expected: exampleValue(row.expected),
      actual: exampleValue(actual),
    },
  };
}
