import { equals } from "../examples.ts";
import {
  arrayElementWidth,
  type ArrayValue,
  arrayWitness,
  isArray,
} from "./arrays.ts";
import { type BytesValue, byteWitness, isBytes } from "./bytes.ts";
import {
  type IntegerScalar,
  type IntegerValue,
  integerWidth,
  optionType,
  type RecordShapes,
} from "./expression.ts";
import { fields } from "./records.ts";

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
  >(([name, value]) =>
    value === null
      ? []
      : typeof value === "object" && !isBytes(value) && !isArray(value)
      ? Object.entries(value).map<[string, IntegerScalar]>(([field, val]) => [
        name + "." + field,
        val,
      ])
      : [[name, value]]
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
