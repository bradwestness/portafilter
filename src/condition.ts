import { VerificationError } from "./model.ts";
import type {
  Comparison,
  Condition,
  Inputs,
  Reference,
  Scalar,
  StringTest,
  Value,
} from "./model.ts";

export const truth: Condition = { kind: "constant", value: true };

export function and(left: Condition, right: Condition): Condition {
  return { kind: "and", left, right };
}

export function not(operand: Condition): Condition {
  return { kind: "not", operand };
}

function isPlainRecord(
  value: Value,
): value is Readonly<Record<string, Scalar>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readResult(
  value: Value,
  field: string | undefined,
): Value | undefined {
  if (field === undefined) return value;
  return isPlainRecord(value) && Object.hasOwn(value, field)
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
    case "string":
      return stringMatches(
        readReference(condition.reference, inputs, result),
        condition.test,
      );
    case "compare": {
      const actual = readReference(condition.reference, inputs, result);
      if (actual === undefined) {
        throw new VerificationError(
          "scenario",
          "Contract references a missing value.",
        );
      }
      return compares(actual, condition.operator, condition.value);
    }
    case "compareRef": {
      const left = readReference(condition.left, inputs, result);
      const right = readReference(condition.right, inputs, result);
      if (left === undefined || right === undefined) {
        throw new VerificationError(
          "scenario",
          "Contract references a missing value.",
        );
      }
      return typeof right === "string" || typeof right === "number" ||
          typeof right === "boolean"
        ? compares(left, condition.operator, right)
        : false;
    }
  }
}

export function stringMatches(
  value: Value | undefined,
  test: StringTest,
): boolean {
  if (typeof value !== "string") {
    throw new VerificationError("check", "String predicate requires text.");
  }
  switch (test.kind) {
    case "length":
      return compares(value.length, test.operator, test.units);
    case "empty":
      return value.length === 0;
    case "ascii":
      // deno-lint-ignore no-control-regex
      return !/[^\x00-\x7f]/.test(value);
    case "printable":
      return !/[^\x20-\x7e]/.test(value);
    case "alphanumeric":
      return !/[^A-Za-z0-9]/.test(value);
    case "control":
      // deno-lint-ignore no-control-regex
      return /[\x00-\x1f\x7f]/.test(value);
    case "starts":
      return value.startsWith(test.text);
    case "ends":
      return value.endsWith(test.text);
    case "contains":
      return value.includes(test.text);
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
