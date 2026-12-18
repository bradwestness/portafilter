import type {
  Comparison,
  Condition,
  Inputs,
  Reference,
  Scalar,
  Value,
} from "./model.ts";

export const truth: Condition = { kind: "constant", value: true };

export function and(left: Condition, right: Condition): Condition {
  return { kind: "and", left, right };
}

export function not(operand: Condition): Condition {
  return { kind: "not", operand };
}

export function readResult(
  value: Value,
  field: string | undefined,
): Value | undefined {
  if (field === undefined) return value;
  return value !== null && typeof value === "object" &&
      Object.hasOwn(value, field)
    ? value[field]
    : undefined;
}

export function evaluate(
  condition: Condition,
  inputs: Inputs,
  result?: Value,
): boolean {
  switch (condition.kind) {
    case "constant":
      return condition.value;
    case "and":
      return evaluate(condition.left, inputs, result) &&
        evaluate(condition.right, inputs, result);
    case "or":
      return evaluate(condition.left, inputs, result) ||
        evaluate(condition.right, inputs, result);
    case "not":
      return !evaluate(condition.operand, inputs, result);
    case "compare": {
      const actual = readReference(condition.reference, inputs, result);
      return compares(actual, condition.operator, condition.value);
    }
  }
}

export function compares(
  left: Value | undefined,
  operator: Comparison,
  right: Scalar,
): boolean {
  if (operator === "eq") return left === right;
  if (operator === "ne") return left !== right;
  if (typeof left !== "number" || typeof right !== "number") return false;
  switch (operator) {
    case "lt":
      return left < right;
    case "le":
      return left <= right;
    case "gt":
      return left > right;
    case "ge":
      return left >= right;
  }
}

function readReference(
  reference: Reference,
  inputs: Inputs,
  result?: Value,
): Value | undefined {
  if (reference.kind === "input") {
    return Object.hasOwn(inputs, reference.name)
      ? inputs[reference.name]
      : undefined;
  }
  return result === undefined ? undefined : readResult(result, reference.field);
}
