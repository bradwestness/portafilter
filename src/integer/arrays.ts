import { VerificationError } from "../model.ts";
import type { IntegerScalar } from "./expression.ts";

export interface ArrayValue {
  array: IntegerScalar[];
}

export function isArray(value: unknown): value is ArrayValue {
  return !!value && typeof value === "object" && "array" in value &&
    Array.isArray(value.array);
}

export function arrayElement(type: string): "i32" | "i64" | undefined {
  const match = /^Array<(i32|i64)>$/.exec(type);
  return match?.[1] as "i32" | "i64" | undefined;
}

export function arrayElementWidth(type: string): 32 | 64 | undefined {
  const element = arrayElement(type);
  if (element === "i32") return 32;
  if (element === "i64") return 64;
}

export function arrayWitness(value: ArrayValue): string[] {
  return value.array.map((item) => String(item));
}

export function parseArrayLiteral(
  text: string,
  line: number,
  scalar: (item: string) => IntegerScalar,
): ArrayValue {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    throw new VerificationError("parse", "Expected an array literal.", line);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return { array: [] };
  const items = inner.split(",").map((part) => {
    const item = part.trim();
    if (!item) {
      throw new VerificationError("parse", "Empty array element.", line);
    }
    const value = scalar(item);
    if (typeof value !== "string") {
      throw new VerificationError(
        "parse",
        "Expected an integer array element.",
        line,
      );
    }
    return value;
  });
  return { array: items };
}
