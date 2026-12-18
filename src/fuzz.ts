import { evaluate } from "./condition.ts";
import { bind } from "./domain.ts";
import {
  type Diagnostic,
  type FuzzBlock,
  type FuzzRange,
  type Scalar,
  type Signature,
  type Value,
  VerificationError,
} from "./model.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";
import { type Constants, parseCondition, parseInput } from "./spec-syntax.ts";

const tick = String.fromCharCode(96);
const header = /^#### Fuzz \((\d+) runs, (.+)\)$/;
const range = new RegExp(
  "^" + tick + "([A-Za-z_][\\w]*)" + tick +
    ":\\s*(int|ascii|ascii_printable|ascii_alphanumeric)\\(([^.]+)\\.\\.=([^)]+)\\)$",
);

function readRange(
  parameter: Signature["parameters"][number],
  text: string,
  line: SourceLine,
  constants: Constants,
): FuzzRange {
  const [, name, kind, low, high] = range.exec(text) ?? [];
  if (name !== parameter.name || !kind || !low || !high) {
    return parseError(
      line,
      "Expected an ordered fuzz range for each parameter.",
    );
  }
  const min = parseInput(low, line.line, constants);
  const max = parseInput(high, line.line, constants);
  if (
    typeof min !== "number" || typeof max !== "number" ||
    !Number.isSafeInteger(min) ||
    !Number.isSafeInteger(max) || min > max ||
    (kind !== "int" && (min < 0 || max > 1024))
  ) {
    return parseError(
      line,
      "Expected bounded integer values or ASCII lengths of 0–1024.",
    );
  }
  return { kind: kind as FuzzRange["kind"], min, max };
}

function property(
  line: SourceLine,
  signature: Signature,
  constants: Constants,
) {
  const [prefix, body, suffix, ...extra] = line.text.split(tick);
  if (prefix !== "- " || !body || suffix !== "" || extra.length) {
    return parseError(line, "Expected a quoted fuzz property.");
  }
  const call = new RegExp(
    '"(?:[^"\\\\]|\\\\.)*"|\\b' + signature.name + "\\s*\\(([^()]*)\\)",
    "g",
  );
  const condition = body.replace(
    call,
    (whole: string, args: string | undefined) => {
      if (args === undefined) return whole;
      const parts = args.trim()
        ? args.split(",").map((name) => name.trim())
        : [];
      if (
        parts.length !== signature.parameters.length ||
        parts.some((name, i) => name !== signature.parameters[i]?.name)
      ) {
        return parseError(
          line,
          "Fuzz properties must call the target with the declared arguments in order.",
        );
      }
      return "result";
    },
  );
  return {
    line: line.line,
    condition: parseCondition(
      condition,
      signature.parameters,
      true,
      line.line,
      constants,
    ),
  };
}

export function parseFuzz(
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  constants: Constants,
): FuzzBlock {
  const [, count, specs] = header.exec(heading.text) ?? [];
  const runs = Number(count);
  const entries = specs?.split(/,\s*/) ?? [];
  if (
    !Number.isInteger(runs) || runs < 1 || runs > 10_000 ||
    entries.length !== signature.parameters.length || !lines.length
  ) {
    return parseError(
      heading,
      "Expected 1–10000 runs, one range per argument, and a property.",
    );
  }
  const ranges = signature.parameters.map((parameter, index) =>
    readRange(parameter, entries[index] ?? "", heading, constants)
  );
  if (runs === 1 && ranges.some(({ min, max }) => min !== max)) {
    return parseError(
      heading,
      "Use at least two runs to exercise both endpoints.",
    );
  }
  return {
    line: heading.line,
    runs,
    ranges,
    properties: lines.map((line) => property(line, signature, constants)),
  };
}

function seeded(seed: number): () => number {
  let state = seed + 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

function intBetween(min: number, max: number, next: () => number): number {
  const random = BigInt(next()) << 32n | BigInt(next());
  return Number(BigInt(min) + random % (BigInt(max) - BigInt(min) + 1n));
}

const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function generate(range: FuzzRange, seed: number, next: () => number): Scalar {
  const size = seed === 0
    ? range.min
    : seed === 1
    ? range.max
    : intBetween(range.min, range.max, next);
  if (range.kind === "int") return size;
  if (range.kind === "ascii_alphanumeric") {
    return Array.from(
      { length: size },
      () => alphabet.charAt(next() % alphabet.length),
    ).join("");
  }
  const min = range.kind === "ascii_printable" ? 32 : 0;
  const max = range.kind === "ascii_printable" ? 126 : 127;
  return Array.from(
    { length: size },
    () => String.fromCharCode(intBetween(min, max, next)),
  ).join("");
}

export interface FuzzInput {
  line: number;
  seed: number;
  args: Scalar[];
  block: FuzzBlock;
}

export function fuzzInputs(blocks: FuzzBlock[]): FuzzInput[] {
  if (blocks.reduce((count, block) => count + block.runs, 0) > 10_000) {
    throw new VerificationError(
      "scenario",
      "A module may execute at most 10000 fuzz runs.",
    );
  }
  return blocks.flatMap((block) =>
    Array.from({ length: block.runs }, (_, seed) => {
      const next = seeded(seed);
      return {
        line: block.line,
        seed,
        block,
        args: block.ranges.map((range) => generate(range, seed, next)),
      };
    })
  );
}

export function checkFuzz(
  signature: Signature,
  given: Parameters<typeof evaluate>[0][],
  inputs: FuzzInput[],
  results: Value[],
): { checked: number; failure?: Diagnostic } {
  for (const [index, input] of inputs.entries()) {
    const args = bind(signature, input.args);
    const value = results[index];
    const preconditions = given.every((condition) => evaluate(condition, args));
    const property = input.block.properties.find(({ condition }) =>
      !evaluate(condition, args, value)
    );
    if (preconditions && !property && value !== undefined) continue;
    return {
      checked: index,
      failure: {
        severity: "error",
        stage: "scenario",
        line: property?.line ?? input.line,
        message: preconditions
          ? "Fuzz property failed."
          : "Generated fuzz input violates a Given clause.",
        witness: {
          kind: "fuzz",
          seed: input.seed,
          inputs: args,
          actual: value,
        },
      },
    };
  }
  return { checked: inputs.length };
}
