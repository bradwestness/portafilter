import { compares, evaluate, readResult, truth } from "./condition.ts";
import { accepts, type Domain, domain } from "./domain.ts";
import type { Unit } from "./graph.ts";
import {
  type Comparison,
  type Condition,
  type Diagnostic,
  type Inputs,
  type Scalar,
  VerificationError,
} from "./model.ts";
import {
  type Path,
  project,
  type ProjectedFunction,
  type Projection,
  resultValue,
} from "./projection.ts";
import { run } from "./process.ts";
import { orderedNumbers, witnessScalar } from "./numeric.ts";
import { solverVerdict } from "./solver-verdict.ts";

interface Partition {
  symbol: string;
  values: Scalar[];
}

interface Query {
  test: string;
  line?: number;
  message: string;
}

type Partitions = Map<string, Partition>;

function literals(condition: Condition): Scalar[] {
  switch (condition.kind) {
    case "constant":
      return [];
    case "compare":
      return [condition.value];
    case "and":
    case "or":
      return [...literals(condition.left), ...literals(condition.right)];
    case "not":
      return literals(condition.operand);
  }
}

function ordering(condition: Condition): boolean {
  switch (condition.kind) {
    case "compare":
      return condition.operator !== "eq" && condition.operator !== "ne";
    case "not":
      return ordering(condition.operand);
    case "and":
    case "or":
      return ordering(condition.left) || ordering(condition.right);
    case "constant":
      return false;
  }
}

function representatives(
  type: Domain,
  values: Scalar[],
  ordered: boolean,
): Scalar[] {
  if (type === "boolean") return [false, true];
  if (typeof type !== "string") return [...type];
  const compared = new Set(values.filter((value) => accepts(type, value)));
  if (type === "number" && ordered) return orderedNumbers(compared);
  let other = 0;
  while (compared.has(type === "number" ? other : String(other))) other++;
  // Equality against finite literals cannot distinguish any remaining values.
  return [...compared, type === "number" ? other : String(other)];
}

function partition(unit: Unit, model: ProjectedFunction): Partitions {
  const conditions = [
    ...unit.spec.given,
    ...unit.spec.contracts.flatMap((
      { when, ensures },
    ) => [when ?? truth, ensures]),
    ...model.paths.map(({ when }) => when),
    ...model.obligations.flatMap(({ when, must }) => [when, must]),
  ];
  const values = conditions.flatMap(literals);
  const ordered = conditions.some(ordering);
  return new Map(
    unit.spec.signature.parameters.map(({ name, type }, index) => [name, {
      symbol: `p${index}`,
      values: representatives(
        domain(type, unit.module.aliases),
        values,
        ordered,
      ),
    }]),
  );
}

function inputComparison(
  name: string,
  operator: Comparison,
  value: Scalar,
  partitions: Partitions,
): string {
  const input = partitions.get(name);
  if (!input) throw new VerificationError("proof", `Unknown input ${name}.`);
  if (operator === "eq" || operator === "ne") {
    const index = input.values.indexOf(value);
    const equality = index < 0 ? "false" : `(= ${input.symbol} ${index})`;
    return operator === "eq" ? equality : `(not ${equality})`;
  }
  if (
    typeof value !== "number" ||
    input.values.some((item) => typeof item !== "number")
  ) {
    throw new VerificationError(
      "proof",
      "Ordered comparison requires numbers.",
    );
  }
  const terms = input.values.flatMap((item, index) =>
    compares(item, operator, value) ? [`(= ${input.symbol} ${index})`] : []
  );
  return `(or false ${terms.join(" ")})`;
}

function resultComparison(
  result: Projection,
  field: string | undefined,
  operator: Comparison,
  value: Scalar,
  partitions: Partitions,
): string {
  if (result.kind === "input" && field === undefined) {
    return inputComparison(result.name, operator, value, partitions);
  }
  const read = result.kind === "input"
    ? undefined
    : readResult(result.kind === "unit" ? null : result.value, field);
  if (
    operator !== "eq" && operator !== "ne" && read !== undefined &&
    (typeof read !== "number" || typeof value !== "number")
  ) {
    throw new VerificationError(
      "proof",
      "Ordered comparison requires numbers.",
    );
  }
  return String(compares(read, operator, value));
}

function encode(
  condition: Condition,
  partitions: Partitions,
  result?: Projection,
): string {
  switch (condition.kind) {
    case "constant":
      return String(condition.value);
    case "and":
    case "or":
      return `(${condition.kind} ${
        encode(condition.left, partitions, result)
      } ${encode(condition.right, partitions, result)})`;
    case "not":
      return `(not ${encode(condition.operand, partitions, result)})`;
    case "compare": {
      const ref = condition.reference;
      if (ref.kind === "input") {
        return inputComparison(
          ref.name,
          condition.operator,
          condition.value,
          partitions,
        );
      }
      if (!result) {
        throw new VerificationError("proof", "Unexpected result reference.");
      }
      return resultComparison(
        result,
        ref.field,
        condition.operator,
        condition.value,
        partitions,
      );
    }
  }
}

function goal(
  unit: Unit,
  model: ProjectedFunction,
  partitions: Partitions,
): { header: string[]; checks: Query[] } {
  const header = [
    "(set-logic QF_LIA)",
    "(set-option :timeout 3000)",
    ...[...partitions.values()].flatMap(({ symbol, values }) => [
      `(declare-const ${symbol} Int)`,
      `(assert (and (<= 0 ${symbol}) (< ${symbol} ${values.length})))`,
    ]),
    ...unit.spec.given.map((condition) =>
      `(assert ${encode(condition, partitions)})`
    ),
  ];
  const obligations = model.obligations.map(({ when, must, name }) => ({
    test: `(and ${encode(when, partitions)} (not ${encode(must, partitions)}))`,
    message:
      `Z3 found a reachable call that violates the input contract for ${name}.`,
  }));
  const contracts = unit.spec.contracts.map(({ when, ensures, line }) => ({
    test: `(and ${encode(when ?? truth, partitions)} (or false ${
      model.paths.map((path) => pathViolation(path, ensures, partitions)).join(
        " ",
      )
    }))`,
    line,
    message: "Z3 found an input that violates the contract.",
  }));
  return { header, checks: [...obligations, ...contracts] };
}

function pathViolation(
  path: Path,
  ensures: Condition,
  partitions: Partitions,
): string {
  return `(and ${encode(path.when, partitions)} (not ${
    encode(ensures, partitions, path.value)
  }))`;
}

async function solve(lines: string[]): Promise<string> {
  try {
    const result = await run(
      "z3",
      ["-in", "-smt2"],
      [...lines, "(exit)", ""].join("\n"),
    );
    if (!result.success) {
      throw new VerificationError(
        "tool",
        "Z3 did not produce the expected proof results.",
      );
    }
    return result.stdout.trim();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new VerificationError("tool", "Z3 was not found on PATH.");
    }
    throw error;
  }
}

async function witness(
  header: string[],
  test: string,
  partitions: Partitions,
): Promise<Inputs> {
  if (!partitions.size) return {};
  const symbols = [...partitions.values()].map(({ symbol }) => symbol);
  const result = await solve([
    ...header,
    `(assert ${test})`,
    "(check-sat)",
    `(get-value (${symbols.join(" ")}))`,
  ]);
  const entries = new Map(
    [...result.matchAll(/\((p\d+)\s+(\d+)\)/g)].map((
      [, name, value],
    ) => [name, Number(value)]),
  );
  return Object.fromEntries(
    [...partitions].map(([name, { symbol, values }]) => {
      const index = entries.get(symbol);
      const value = index === undefined ? undefined : values[index];
      if (value === undefined) {
        throw new VerificationError(
          "tool",
          "The Z3 counterexample could not be decoded.",
        );
      }
      return [name, value];
    }),
  );
}

export async function prove(
  unit: Unit,
): Promise<{ proved: number; failure?: Diagnostic }> {
  const model = project(unit);
  const partitions = partition(unit, model);
  const { header, checks } = goal(unit, model, partitions);
  const [given, ...verdicts] = (await solve([
    ...header,
    "(check-sat)",
    ...checks.flatMap((
      { test },
    ) => ["(push)", `(assert ${test})`, "(check-sat)", "(pop)"]),
  ])).split(/\s+/);
  if (verdicts.length !== checks.length) {
    throw new VerificationError("tool", "Unexpected number of Z3 verdicts.");
  }
  if (solverVerdict(given ?? "") === "proved") {
    throw new VerificationError(
      "proof",
      "Given clauses have no satisfying input.",
    );
  }
  if (solverVerdict(given ?? "") !== "satisfiable") {
    throw new VerificationError(
      "proof",
      "Z3 could not establish a satisfiable precondition.",
    );
  }
  const index = verdicts.findIndex((verdict) =>
    solverVerdict(verdict) !== "proved"
  );
  const check = checks.at(index);
  if (index < 0) return { proved: unit.spec.contracts.length };
  if (!check || solverVerdict(verdicts[index] ?? "") !== "satisfiable") {
    throw new VerificationError(
      "proof",
      "Z3 could not decide the contract.",
      check?.line,
    );
  }

  const inputs = await witness(header, check.test, partitions);
  const path = model.paths.find(({ when }) => evaluate(when, inputs));
  const actual = path ? resultValue(path.value, inputs) : undefined;
  return {
    proved: Math.max(0, index - model.obligations.length),
    failure: {
      severity: "error",
      stage: "proof",
      line: check.line,
      message: check.message,
      witness: {
        kind: "smt",
        inputs: Object.fromEntries(
          Object.entries(inputs).map((
            [name, value],
          ) => [name, witnessScalar(value)]),
        ),
        actual: typeof actual === "number" ? witnessScalar(actual) : actual,
      },
    },
  };
}
