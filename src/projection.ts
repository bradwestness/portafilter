import { and, compares, not, stringMatches, truth } from "./condition.ts";
import { domain } from "./domain.ts";
import { type FunctionNode, resolveCall, type Unit } from "./graph.ts";
import {
  type Atom,
  type Comparison,
  type Condition,
  type Returned,
  type Scalar,
  type Value,
  VerificationError,
} from "./model.ts";

export type Projection = Exclude<Returned, { kind: "call" }>;
type Arguments = ReadonlyMap<string, Atom>;

export interface Path {
  when: Condition;
  value: Projection;
}

export interface Obligation {
  when: Condition;
  must: Condition;
  name: string;
}

export interface ProjectedFunction {
  paths: Path[];
  obligations: Obligation[];
}

function substitute(atom: Atom, args: Arguments): Atom {
  if (atom.kind === "literal") return atom;
  const argument = args.get(atom.name);
  if (!argument) {
    throw new VerificationError("proof", `Unbound input ${atom.name}.`);
  }
  return argument;
}

function equal(left: Scalar, right: Scalar, operator: Comparison): Condition {
  if (
    operator !== "eq" && operator !== "ne" &&
    (typeof left !== "number" || typeof right !== "number")
  ) {
    throw new VerificationError(
      "proof",
      "Ordered comparison requires numbers.",
    );
  }
  return {
    kind: "constant",
    value: compares(left, operator, right),
  };
}

function bindCondition(condition: Condition, args: Arguments): Condition {
  switch (condition.kind) {
    case "and":
    case "or":
      return {
        kind: condition.kind,
        left: bindCondition(condition.left, args),
        right: bindCondition(condition.right, args),
      };
    case "not":
      return not(bindCondition(condition.operand, args));
    case "string": {
      if (condition.reference.kind !== "input") {
        throw new VerificationError(
          "proof",
          "Unexpected result in a precondition.",
        );
      }
      const parameter = substitute(condition.reference, args);
      return parameter.kind === "literal"
        ? {
          kind: "constant",
          value: stringMatches(parameter.value, condition.test),
        }
        : { ...condition, reference: parameter };
    }
    case "compareRef":
      throw new VerificationError(
        "proof",
        "Comparing two bindings is unsupported in scalar preconditions.",
      );
    case "compare": {
      if (condition.reference.kind !== "input") {
        throw new VerificationError(
          "proof",
          "Unexpected result in a precondition.",
        );
      }
      const parameter = substitute(condition.reference, args);
      return parameter.kind === "literal"
        ? equal(parameter.value, condition.value, condition.operator)
        : { ...condition, reference: parameter };
    }
    case "constant":
      return condition;
  }
}

function allowed(
  arg: Atom,
  expected: ReturnType<typeof domain>,
  inputTypes: Map<string, ReturnType<typeof domain>>,
): Condition {
  const actual = arg.kind === "literal"
    ? typeof arg.value
    : inputTypes.get(arg.name);
  const primitive = (type: typeof actual) =>
    Array.isArray(type) ? "string" : type;
  if (primitive(actual) !== primitive(expected)) {
    return { kind: "constant", value: false };
  }
  if (!Array.isArray(expected)) return truth;
  if (arg.kind === "literal") {
    return { kind: "constant", value: expected.includes(arg.value) };
  }
  return expected.reduce<Condition>((left, value) => ({
    kind: "or",
    left,
    right: { kind: "compare", reference: arg, operator: "eq", value },
  }), { kind: "constant", value: false });
}

export function project(unit: Unit): ProjectedFunction {
  const paths: Path[] = [];
  const obligations: Obligation[] = [];
  const parameters = unit.fn.signature.parameters;
  const inputTypes = new Map(
    parameters.map((
      { name, type },
    ) => [name, domain(type, unit.module.aliases)]),
  );
  let visits = 0;

  function emit(
    node: FunctionNode,
    active: Condition,
    value: Returned,
    args: Arguments,
  ): void {
    if (++visits > 512) {
      throw new VerificationError(
        "proof",
        "The expanded function exceeds 512 paths and calls.",
      );
    }
    if (value.kind !== "call") {
      paths.push({
        when: active,
        value: value.kind === "record" || value.kind === "unit"
          ? value
          : substitute(value, args),
      });
      return;
    }
    const callee = resolveCall(node, value.name);
    const binding = new Map<string, Atom>();
    const required = callee.fn.signature.parameters.map(
      ({ name, type }, index) => {
        const argument = value.args[index];
        if (!argument) {
          throw new VerificationError("check", "Missing call argument.");
        }
        const bound = substitute(argument, args);
        binding.set(name, bound);
        return allowed(
          bound,
          domain(type, callee.unit.module.aliases),
          inputTypes,
        );
      },
    );
    const requires =
      callee.unit.document.functions.find(({ signature }) =>
        signature.name === callee.fn.signature.name
      )?.given ?? [];
    const constraints = [
      ...required,
      ...[...requires, ...(callee.boundary?.given ?? [])].map((condition) =>
        bindCondition(condition, binding)
      ),
    ];
    obligations.push({
      when: active,
      must: constraints.reduce(and, truth),
      name: value.name,
    });
    walk(callee, active, binding);
  }

  function walk(node: FunctionNode, active: Condition, args: Arguments): void {
    let remaining = active;
    for (const branch of node.fn.cases) {
      const guard = bindCondition(branch.when, args);
      emit(node, and(remaining, guard), branch.value, args);
      remaining = and(remaining, not(guard));
    }
    emit(node, remaining, node.fn.otherwise, args);
  }

  walk(
    { unit, fn: unit.fn },
    truth,
    new Map(parameters.map(({ name }) => [name, { kind: "input", name }])),
  );
  return { paths, obligations };
}

export function resultValue(
  projection: Projection,
  inputs: Readonly<Record<string, Scalar>>,
): Value {
  if (projection.kind === "unit") return null;
  if (projection.kind !== "input") return projection.value;
  const result = inputs[projection.name];
  if (result === undefined) {
    throw new VerificationError(
      "proof",
      "A projected input could not be decoded.",
    );
  }
  return result;
}
