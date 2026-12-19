import { VerificationError } from "../model.ts";

export interface Term {
  sort: "Bool" | "Int" | "Bytes" | "Array";
  code: string;
  width?: number;
  lengthCode?: string;
  elementWidth?: number;
  bits?: { width: number; code: string };
}

export interface Obligation {
  test: string;
  message: string;
}

export function numeral(value: string | bigint): string {
  const text = String(value);
  return text.startsWith("-") ? `(- ${text.slice(1)})` : text;
}

export function conjunction(parts: string[]): string {
  if (!parts.length) return "true";
  return parts.length === 1 ? parts[0] ?? "true" : `(and ${parts.join(" ")})`;
}

export function solverSort(term: Term): string {
  if (term.sort === "Bytes") return "String";
  if (term.sort === "Array") return "(Array Int Int)";
  return term.sort;
}

export function sort(term: Term, expected: Term["sort"]): string {
  if (term.sort !== expected) {
    throw new VerificationError(
      "proof",
      `Expected ${
        {
          Bool: "a boolean",
          Int: "an integer",
          Bytes: "a byte sequence",
          Array: "an array sequence",
        }[expected]
      } expression.`,
    );
  }
  return term.code;
}

export const int = (code: string, width?: number): Term =>
  width === undefined ? { sort: "Int", code } : { sort: "Int", code, width };

export const bool = (code: string): Term => ({ sort: "Bool", code });

export function within(value: string, width: number): string {
  const half = 1n << BigInt(width - 1);
  return `(and (<= ${numeral(-half)} ${value}) (< ${value} ${half}))`;
}

export function widthGuard(bytes: string): string {
  return `(<= (str.len ${bytes}) 9007199254740991)`;
}

export function wrap(value: string, width: number): string {
  const half = 1n << BigInt(width - 1);
  return `(- (mod (+ ${value} ${half}) ${2n * half}) ${half})`;
}

export function bits(value: Term, width: number): string {
  return value.bits?.width === width
    ? value.bits.code
    : `((_ int2bv ${width}) ${value.code})`;
}

export function signed(value: string, width: number): Term {
  const power = 1n << BigInt(width);
  const code =
    `(let ((signed_bits ${value})) (ite (bvslt signed_bits (_ bv0 ${width})) (- (bv2int signed_bits) ${power}) (bv2int signed_bits)))`;
  return { sort: "Int", code, width, bits: { width, code: value } };
}

export function absolute(term: string): string {
  return `(ite (< ${term} 0) (- ${term}) ${term})`;
}

export function quotient(a: string, b: string): string {
  return `(let ((abs_quotient (div ${absolute(a)} ${
    absolute(b)
  }))) (ite (= (< ${a} 0) (< ${b} 0)) abs_quotient (- abs_quotient)))`;
}
