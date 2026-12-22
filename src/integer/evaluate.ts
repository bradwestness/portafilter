import { type ArrayValue, isArray } from "./arrays.ts";
import { type BytesValue, isBytes } from "./bytes.ts";
import { type OverflowMode, VerificationError } from "../model.ts";
import type { Expression, IntegerScalar, Operator } from "./expression.ts";

type Value = bigint | boolean | BytesValue | ArrayValue;

function numeric(value: Value): bigint {
  if (typeof value !== "bigint") {
    throw new VerificationError("scenario", "Expected an integer value.");
  }
  return value;
}

function boolean(value: Value): boolean {
  if (typeof value !== "boolean") {
    throw new VerificationError("scenario", "Expected a boolean value.");
  }
  return value;
}

function arithmetic(operator: Operator, left: bigint, right: bigint): Value {
  switch (operator) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    case "%":
      return left % right;
    case "&":
      return left & right;
    case "|":
      return left | right;
    case "^":
      return left ^ right;
    case "<<":
      return left << right;
    case ">>":
      return left >> right;
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    case ">=":
      return left >= right;
    default:
      throw new VerificationError("scenario", "Unsupported integer property.");
  }
}

export function decodeValue(
  value: IntegerScalar | BytesValue | ArrayValue,
): Value {
  return typeof value === "string" ? BigInt(value) : value;
}

function equalValues(left: Value, right: Value): boolean {
  if (isBytes(left) && isBytes(right)) {
    return left.bytes.length === right.bytes.length &&
      left.bytes.every((value, index) => value === right.bytes[index]);
  }
  if (isArray(left) && isArray(right)) {
    return left.array.length === right.array.length &&
      left.array.every((value, index) => value === right.array[index]);
  }
  return left === right;
}

function binaryValue(
  expression: Extract<Expression, { kind: "binary" }>,
  recurse: (value: Expression) => Value,
  wrap: (value: Value) => Value,
): Value {
  const left = recurse(expression.left);
  if (expression.operator === "and") {
    return boolean(left) && boolean(recurse(expression.right));
  }
  if (expression.operator === "or") {
    return boolean(left) || boolean(recurse(expression.right));
  }
  if (expression.operator === "implies") {
    return !boolean(left) || boolean(recurse(expression.right));
  }
  const right = recurse(expression.right);
  if (expression.operator === "==" || expression.operator === "!=") {
    const equal = equalValues(left, right);
    return expression.operator === "==" ? equal : !equal;
  }
  return wrap(
    arithmetic(expression.operator, numeric(left), numeric(right)),
  );
}

function evaluateQuantifier(
  expression: Extract<Expression, { kind: "forall" | "exists" | "count" }>,
  names: ReadonlyMap<string, Value>,
  mode: OverflowMode,
  width: number,
  preNames: ReadonlyMap<string, Value> | undefined,
  recurse: (value: Expression) => Value,
): Value {
  const low = numeric(recurse(expression.low));
  const high = numeric(recurse(expression.high));
  if (high - low > 10_000n) {
    throw new VerificationError(
      "scenario",
      "Concrete quantifier exceeds 10000 values.",
    );
  }
  const scope = new Map(names);
  let count = 0n;
  for (let value = low; value < high; value++) {
    scope.set(expression.name, value);
    const holds = boolean(
      evaluateInteger(expression.body, scope, mode, width, preNames),
    );
    if (expression.kind === "forall" && !holds) return false;
    if (expression.kind === "exists" && holds) return true;
    if (expression.kind === "count" && holds) count++;
  }
  return expression.kind === "forall"
    ? true
    : expression.kind === "exists"
    ? false
    : count;
}

function sortedElements(value: Value): string[] | undefined {
  if (isBytes(value)) {
    return [...value.bytes].sort((x, y) => x - y).map(String);
  }
  if (isArray(value)) {
    return [...value.array].map(BigInt)
      .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
      .map(String);
  }
  return undefined;
}

function evaluatePermutation(
  expression: Extract<Expression, { kind: "permutation" }>,
  recurse: (value: Expression) => Value,
): boolean {
  const left = recurse(expression.left);
  const right = recurse(expression.right);
  const sameKind = (isBytes(left) && isBytes(right)) ||
    (isArray(left) && isArray(right));
  const a = sameKind ? sortedElements(left) : undefined;
  const b = sameKind ? sortedElements(right) : undefined;
  if (!a || !b) {
    throw new VerificationError(
      "scenario",
      "permutation(...) requires two byte or array sequences of the same kind.",
    );
  }
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function evaluateInteger(
  expression: Expression,
  names: ReadonlyMap<string, Value>,
  mode: OverflowMode,
  width: number,
  preNames?: ReadonlyMap<string, Value>,
): Value {
  const recurse = (value: Expression) =>
    evaluateInteger(value, names, mode, width, preNames);
  const wrap = (value: Value) =>
    mode === "bv" && typeof value === "bigint"
      ? BigInt.asIntN(width, value)
      : value;
  switch (expression.kind) {
    case "forall":
    case "exists":
    case "count":
      return evaluateQuantifier(
        expression,
        names,
        mode,
        width,
        preNames,
        recurse,
      );
    case "permutation":
      return evaluatePermutation(expression, recurse);
    case "unit":
      throw new VerificationError("scenario", "Expected a scalar value.");
    case "old":
      if (!preNames) {
        throw new VerificationError(
          "scenario",
          "old(...) requires pre-state values.",
        );
      }
      return evaluateInteger(expression.operand, preNames, mode, width);
    case "bytes":
      return expression.value;
    case "length": {
      const value = recurse(expression.operand);
      if (isBytes(value)) return BigInt(value.bytes.length);
      if (isArray(value)) return BigInt(value.array.length);
      throw new VerificationError(
        "scenario",
        "Expected a byte or array sequence.",
      );
    }
    case "load": {
      const value = recurse(expression.operand);
      const index = numeric(recurse(expression.index));
      if (isBytes(value)) {
        const item = value.bytes[Number(index)];
        if (item === undefined) {
          throw new VerificationError(
            "scenario",
            "Byte index is out of bounds.",
          );
        }
        return BigInt(item);
      }
      if (isArray(value)) {
        const item = value.array[Number(index)];
        if (item === undefined) {
          throw new VerificationError(
            "scenario",
            "Array index is out of bounds.",
          );
        }
        return BigInt(item);
      }
      throw new VerificationError(
        "scenario",
        "Expected a byte or array sequence.",
      );
    }
    case "none":
      throw new VerificationError(
        "scenario",
        "Expected a scalar or a present option.",
      );
    case "unwrap": {
      const value = names.get("result#payload." + expression.field);
      if (names.get("result#present") !== true || value === undefined) {
        throw new VerificationError(
          "scenario",
          "Optional return has no such payload field.",
        );
      }
      return value;
    }
    case "call":
      throw new VerificationError(
        "scenario",
        "Concrete integer properties use the declared invocation result.",
      );
    case "record":
      throw new VerificationError(
        "scenario",
        "Expected a scalar integer property.",
      );
    case "boolean":
      return expression.value;
    case "integer":
      return wrap(BigInt(expression.value));
    case "name": {
      const value = names.get(expression.name);
      if (value === undefined) {
        throw new VerificationError("scenario", "Unknown integer input.");
      }
      return value;
    }
    case "if":
      return recurse(
        boolean(recurse(expression.condition)) ? expression.yes : expression.no,
      );
    case "unary": {
      const value = recurse(expression.operand);
      if (expression.operator === "not") return !boolean(value);
      return wrap(
        expression.operator === "-" ? -numeric(value) : ~numeric(value),
      );
    }
    case "binary":
      return binaryValue(expression, recurse, wrap);
    case "wrap":
      return BigInt.asIntN(
        expression.width,
        numeric(recurse(expression.operand)),
      );
  }
}
