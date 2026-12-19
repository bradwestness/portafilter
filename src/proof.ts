import {
  compares,
  evaluate,
  readResult,
  stringMatches,
  truth,
} from "./condition.ts";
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
import { solve } from "./solver.ts";
import { orderedNumbers, witnessScalar } from "./numeric.ts";
import {
  decodeString,
  smtString,
  stringDomain,
  StringPredicates,
} from "./string-proof.ts";
import { solverVerdict } from "./solver-verdict.ts";

type Partition =
  | { symbol: string; kind: "string"; predicates: StringPredicates }
  | { symbol: string; kind: "finite"; values: Scalar[] };

interface Query {
  test: string;
  line?: number;
  message: string;
}

type Partitions = Map<string, Partition>;

function literals(condition: Condition): Scalar[] {
  switch (condition.kind) {
    case "constant":
    case "string":
    case "compareRef":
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
    case "compareRef":
      return condition.operator !== "eq" && condition.operator !== "ne";
    case "not":
      return ordering(condition.operand);
    case "and":
    case "or":
      return ordering(condition.left) || ordering(condition.right);
    case "constant":
    case "string":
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

function usesStringPredicate(condition: Condition): boolean {
  switch (condition.kind) {
    case "string":
      return true;
    case "and":
    case "or":
      return usesStringPredicate(condition.left) ||
        usesStringPredicate(condition.right);
    case "not":
      return usesStringPredicate(condition.operand);
    default:
      return false;
  }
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
  const strings = conditions.some(usesStringPredicate);
  return new Map(unit.spec.signature.parameters.map(({ name, type }, index) => {
    const symbol = `p${index}`;
    const input = domain(type, unit.module.aliases);
    const partition: Partition = strings && input === "string"
      ? { symbol, kind: "string", predicates: new StringPredicates(symbol) }
      : {
        symbol,
        kind: "finite",
        values: representatives(input, values, ordered),
      };
    return [name, partition];
  }));
}

function inputComparison(
  name: string,
  operator: Comparison,
  value: Scalar,
  partitions: Partitions,
): string {
  const input = partitions.get(name);
  if (!input) throw new VerificationError("proof", `Unknown input ${name}.`);
  if (input.kind === "string") {
    if (operator !== "eq" && operator !== "ne") {
      throw new VerificationError(
        "proof",
        "Ordered comparison requires numbers.",
      );
    }
    const eq = typeof value === "string"
      ? `(= ${input.symbol} ${smtString(value)})`
      : "false";
    return operator === "eq" ? eq : `(not ${eq})`;
  }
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
  if (read === undefined) return "false";
  return String(compares(read, operator, value));
}

function encodeString(
  condition: Extract<Condition, { kind: "string" }>,
  partitions: Partitions,
  result?: Projection,
): string {
  const { reference, test } = condition;
  if (reference.kind === "result" && !result) {
    throw new VerificationError("proof", "Unexpected result reference.");
  }
  const name = reference.kind === "input"
    ? reference.name
    : result?.kind === "input" && reference.field === undefined
    ? result.name
    : undefined;
  if (name === undefined) {
    const value = result?.kind === "record" || result?.kind === "literal"
      ? result.value
      : undefined;
    const literal = value !== undefined && reference.kind === "result"
      ? readResult(value, reference.field)
      : undefined;
    if (typeof literal !== "string") {
      return "false";
    }
    return String(stringMatches(literal, test));
  }
  const input = partitions.get(name);
  if (!input) throw new VerificationError("proof", `Unknown input ${name}.`);
  if (input.kind === "string") return input.predicates.bind(test);
  if (input.values.some((value) => typeof value !== "string")) {
    throw new VerificationError("proof", "String predicate requires text.");
  }
  const terms = input.values.flatMap((value, index) =>
    stringMatches(value, test) ? [`(= ${input.symbol} ${index})`] : []
  );
  return `(or false ${terms.join(" ")})`;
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
    case "string":
      return encodeString(condition, partitions, result);
    case "compareRef":
      throw new VerificationError(
        "proof",
        "Comparing two bindings is unsupported in scalar SMT proofs.",
      );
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
  const given = unit.spec.given.map((condition) =>
    `(assert ${encode(condition, partitions)})`
  );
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
  const header = [
    [...partitions.values()].some(({ kind }) => kind === "string")
      ? "(set-logic ALL)"
      : "(set-logic QF_LIA)",
    "(set-option :timeout 3000)",
    ...[...partitions.values()].flatMap((input) =>
      input.kind === "string"
        ? [...stringDomain(input.symbol), ...input.predicates.constraints()]
        : [
          `(declare-const ${input.symbol} Int)`,
          `(assert (and (<= 0 ${input.symbol}) (< ${input.symbol} ${input.values.length})))`,
        ]
    ),
    ...given,
  ];
  return { header, checks: [...obligations, ...contracts] };
}

function definedResult(
  condition: Condition,
  partitions: Partitions,
  result: Projection,
): string {
  switch (condition.kind) {
    case "constant":
      return "true";
    case "not":
      return definedResult(condition.operand, partitions, result);
    case "and":
    case "or": {
      const left = definedResult(condition.left, partitions, result);
      const right = definedResult(condition.right, partitions, result);
      if (left === "true" && right === "true") return "true";
      const test = encode(condition.left, partitions, result);
      const shortCircuit = condition.kind === "or" ? test : `(not ${test})`;
      return `(and ${left} (or ${shortCircuit} ${right}))`;
    }
    case "compareRef":
      return "false";
    default:
      return String(resultOperandExists(condition, result));
  }
}

function resultOperandExists(
  condition: Extract<Condition, { kind: "compare" | "string" }>,
  result: Projection,
): boolean {
  const ref = condition.reference;
  if (ref.kind === "input") return true;
  if (result.kind === "input") return ref.field === undefined;
  const value = readResult(
    result.kind === "unit" ? null : result.value,
    ref.field,
  );
  if (condition.kind === "string") return typeof value === "string";
  if (condition.operator === "eq" || condition.operator === "ne") {
    return value !== undefined;
  }
  return typeof value === "number" && typeof condition.value === "number";
}

function pathViolation(
  path: Path,
  ensures: Condition,
  partitions: Partitions,
): string {
  const active = encode(path.when, partitions);
  const defined = definedResult(ensures, partitions, path.value);
  const holds = encode(ensures, partitions, path.value);
  return `(and ${active} (not (and ${defined} ${holds})))`;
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
    [...result.matchAll(/\((p\d+)\s+(\d+|"[^"]*")\)/g)].map((
      [, name, value],
    ) => [name, value]),
  );
  return Object.fromEntries(
    [...partitions].map(([name, input]) => {
      const encoded = entries.get(input.symbol);
      const value = encoded === undefined
        ? undefined
        : input.kind === "string"
        ? decodeString(encoded)
        : input.values[Number(encoded)];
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
