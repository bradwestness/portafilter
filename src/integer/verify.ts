import { checkIntegerBudget } from "../budget.ts";
import { type IntegerUnit, loadIntegerGraph } from "./graph.ts";
import { callEncoder } from "./calls.ts";
import { readFixtureBytes } from "../cases.ts";
import {
  arrayElementWidth,
  type ArrayValue,
  arrayWitness,
  isArray,
} from "./arrays.ts";
import { type BytesValue, byteWitness, isBytes } from "./bytes.ts";
import { checkFuzzInputs, checkIntegerFuzz, fuzzRuns } from "./fuzz.ts";
import { checkIntegerScenarios } from "./scenario.ts";
import { checkIntegerSequences } from "./sequence.ts";
import { checkIntegerSimulations } from "./simulate.ts";
import { equals, executeRunner, prepareRunner } from "../examples.ts";
import {
  type Diagnostic,
  type Spec,
  type SpecDocument,
  VerificationError,
} from "../model.ts";
import { decodeValue, evaluateInteger } from "./evaluate.ts";
import {
  type IntegerCell,
  type IntegerExample,
  type IntegerScalar,
  type IntegerValue,
  integerWidth,
  optionType,
  type RecordShapes,
} from "./expression.ts";
import { fields, type Invariants } from "./records.ts";
import { proveInteger, widthOf } from "./proof.ts";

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
  failure?: Diagnostic;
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
  };
  for (const unit of units) {
    const proofs = [
      { unit, spec: unit.spec },
      ...unit.overlays.map((spec) => ({ unit, spec })),
      ...unit.bindingProofs,
    ];
    for (const selected of proofs) {
      const { unit: target, spec } = selected;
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
          result.failure = {
            ...proof.failure,
            spec: unit.path,
            target: target.fn.signature.name,
            message: spec === target.spec
              ? proof.failure.message
              : "Interface refinement failed. " + proof.failure.message,
          };
          return result;
        }
      } catch (error) {
        throw error instanceof VerificationError
          ? error.inSpec(unit.path)
          : error;
      }
    }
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
  for (const [index, unit] of units.entries()) {
    try {
      const failure = await runConcrete(temp, index, unit, result);
      if (failure) {
        result.failure = {
          ...failure,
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
  return result;
}

async function runConcrete(
  temp: string,
  index: number,
  unit: IntegerUnit,
  report: Result,
): Promise<Diagnostic | undefined> {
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
  if (examples.failure) return examples.failure;

  const scenario = await checkIntegerScenarios(temp, index, unit);
  if (scenario.failure) return scenario.failure;

  const runs = fuzzRuns(spec.integers?.fuzz ?? []);
  if (!runs.length) return;
  const width = widthOf(spec, records);
  const badInput = checkFuzzInputs(spec, width, runs);
  if (badInput) return badInput;
  const outputs = await executeInputs(
    temp,
    `integer-fuzz-${index}`,
    spec,
    runnerModule,
    runs.map(({ args }) => args),
  );
  const fuzz = checkIntegerFuzz(spec, width, runs, outputs);
  report.fuzz += fuzz.fuzz;
  return fuzz.failure;
}

export function valid(
  value: IntegerValue | undefined,
  type: string,
  records: RecordShapes,
): boolean {
  if (type === "void") return value === null;
  const inner = optionType(type);
  if (inner) return value === null || valid(value, inner, records);
  if (value === null) return false;
  if (type === "bytes") return isBytes(value);
  if (isBytes(value)) return false;
  const elemWidth = arrayElementWidth(type);
  if (elemWidth) {
    return isArray(value) &&
      value.array.every((item) =>
        typeof item === "string" &&
        BigInt.asIntN(elemWidth, BigInt(item)) === BigInt(item)
      );
  }
  if (isArray(value)) return false;
  if (type === "boolean") return typeof value === "boolean";
  const width = integerWidth(type);
  if (width) {
    return typeof value === "string" &&
      BigInt.asIntN(width, BigInt(value)) === BigInt(value);
  }
  const shape = fields(type, records);
  return typeof value === "object" && !!shape &&
    Object.keys(shape).length === Object.keys(value).length &&
    Object.entries(shape).every(([name, type]) =>
      valid(value[name], type, records)
    );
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

export function generate(value: IntegerValue): string {
  if (value === null) return "null";
  if (isBytes(value)) return `new Uint8Array(${JSON.stringify(value.bytes)})`;
  if (isArray(value)) {
    return `[${value.array.map((item) => generate(item)).join(", ")}]`;
  }
  if (typeof value === "string") return `BigInt(${JSON.stringify(value)})`;
  if (typeof value === "boolean") return String(value);
  return `{${
    Object.entries(value).map(([field, value]) =>
      JSON.stringify(field) + ": " + generate(value)
    ).join(", ")
  }}`;
}

export function flattened(
  inputs: Record<string, IntegerValue>,
): [string, IntegerScalar | BytesValue | ArrayValue][] {
  return Object.entries(inputs).flatMap<
    [string, IntegerScalar | BytesValue | ArrayValue]
  >((
    [name, value],
  ) =>
    value === null
      ? []
      : typeof value === "object" && !isBytes(value) && !isArray(value)
      ? Object.entries(value).map<[string, IntegerScalar]>((
        [field, value],
      ) => [name + "." + field, value])
      : [[name, value]]
  );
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
      Object.entries(value).map((
        [field, scalar],
      ) => [field, decodeValue(scalar)]),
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
): Promise<Pick<Result, "examples" | "failure">> {
  const plan = spec.integers;
  const examples = await Promise.all(
    (plan?.examples ?? []).map((row) => resolveExample(path, row)),
  );
  if (!examples.length) return { examples: 0 };
  const inputs = examples.map((row) => exampleInput(spec, row, records));
  const width = widthOf(spec, records);
  for (const [index, row] of examples.entries()) {
    const input = inputs[index] ?? {};
    if (!satisfiesInvariant(spec, width, constraints, input)) {
      return {
        examples: index,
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
        examples: index,
        failure: exampleFailure(
          row,
          inputs[index] ?? {},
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
  for (const [index, row] of examples.entries()) {
    const actual = outputs[index];
    if (actual === undefined || !matchExample(actual, row.expected)) {
      return {
        examples: index,
        failure: exampleFailure(
          row,
          inputs[index] ?? {},
          outputs[index],
          "Integer example return value does not match.",
        ),
      };
    }
  }
  return { examples: examples.length };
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

export function matchExample(
  actual: IntegerValue,
  expected: IntegerValue,
): boolean {
  if (isBytes(actual) || isBytes(expected)) {
    return isBytes(actual) && isBytes(expected) &&
      actual.bytes.length === expected.bytes.length &&
      actual.bytes.every((value, index) => value === expected.bytes[index]);
  }
  if (isArray(actual) || isArray(expected)) {
    return isArray(actual) && isArray(expected) &&
      actual.array.length === expected.array.length &&
      actual.array.every((value, index) => value === expected.array[index]);
  }
  return equals(actual, expected);
}

export function exampleValue(
  value: IntegerValue | undefined,
): import("../model.ts").Value | undefined {
  if (isBytes(value)) return byteWitness(value);
  if (isArray(value)) return arrayWitness(value);
  return value;
}

export function witnessInput(
  value: IntegerScalar | BytesValue | ArrayValue,
): IntegerScalar | string[] {
  if (isBytes(value)) return byteWitness(value);
  if (isArray(value)) return arrayWitness(value);
  return value;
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
