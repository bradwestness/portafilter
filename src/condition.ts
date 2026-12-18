import type { Condition, Reference, Scalar, Value } from "./model.ts";

export const truth: Condition = { kind: "constant", value: true };

export function and(left: Condition, right: Condition): Condition {
  return { kind: "and", left, right };
}

export function not(operand: Condition): Condition {
  return { kind: "not", operand };
}

/** Records in the profile are plain own-property data. */
export function readResult(
  value: Value,
  field: string | undefined,
): Scalar | Value | undefined {
  if (field === undefined) return value;
  return typeof value === "object" && Object.hasOwn(value, field)
    ? value[field]
    : undefined;
}

export function evaluate(
  condition: Condition,
  input: number,
  result?: Value,
): boolean {
  switch (condition.kind) {
    case "constant":
      return condition.value;
    case "and":
      return evaluate(condition.left, input, result) &&
        evaluate(condition.right, input, result);
    case "or":
      return evaluate(condition.left, input, result) ||
        evaluate(condition.right, input, result);
    case "not":
      return !evaluate(condition.operand, input, result);
    case "compare": {
      const actual = readReference(condition.reference, input, result);
      return condition.operator === "eq"
        ? actual === condition.value
        : actual !== condition.value;
    }
  }
}

function readReference(
  reference: Reference,
  input: number,
  result?: Value,
): number | Value | undefined {
  if (reference.kind === "input") return input;
  return result === undefined ? undefined : readResult(result, reference.field);
}

export function numericLiterals(condition: Condition): number[] {
  switch (condition.kind) {
    case "constant":
      return [];
    case "and":
    case "or":
      return [
        ...numericLiterals(condition.left),
        ...numericLiterals(condition.right),
      ];
    case "not":
      return numericLiterals(condition.operand);
    case "compare":
      return typeof condition.value === "number" ? [condition.value] : [];
  }
}
