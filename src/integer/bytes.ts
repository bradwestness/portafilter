import { decodeLiteral } from "../string-literal.ts";

export interface BytesValue {
  bytes: number[];
}

export function isBytes(value: unknown): value is BytesValue {
  return value !== null && typeof value === "object" && "bytes" in value &&
    Array.isArray(value.bytes);
}

/** Decode byte escapes directly while encoding ordinary source text as UTF-8. */
export function parseBytes(source: string): BytesValue {
  const quote = source.charAt(1);
  const body = source.slice(2, -1);
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  let segment = "";
  const flush = () => {
    const text = decodeLiteral(quote + segment + quote);
    if (!text.isWellFormed()) {
      throw new Error("Byte text must be valid Unicode.");
    }
    for (const byte of encoder.encode(text)) bytes.push(byte);
    segment = "";
  };
  for (let index = 0; index < body.length; index++) {
    const char = body.charAt(index);
    if (char !== "\\") {
      segment += char;
      continue;
    }
    const marker = body.charAt(index + 1);
    if (marker !== "x") {
      segment += char + marker;
      index++;
      continue;
    }
    const hex = body.slice(index + 2, index + 4);
    if (!/^[0-9a-f]{2}$/i.test(hex)) throw new Error("Malformed byte escape.");
    flush();
    bytes.push(Number.parseInt(hex, 16));
    index += 3;
  }
  flush();
  return { bytes };
}

export function byteWitness(bytes: BytesValue): string {
  return bytes.bytes.map((value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}
